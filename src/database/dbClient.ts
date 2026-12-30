// SPDX-License-Identifier: AGPL-3.0-or-later
import { type ChildProcess, fork } from 'node:child_process';
import path from 'node:path';
import { SqlightEngineError } from './dbEngine';
import type {
  WorkerEnvelopeRequest,
  WorkerEnvelopeResponse,
  WorkerRequest,
  WorkerResponseMap,
} from '../shared/protocol';
import type {
  CellValue,
  DatabaseEncryptionConfig,
  DatabaseSchema,
  DeleteImpactAnalysis,
  FetchRowsRequest,
  FetchRowsResponse,
  QueryResult,
  RelatedRecordRequest,
  RelatedRecordResult,
  RowIdentifier,
  SortSpec,
  StagedOperation,
} from '../shared/types';

interface PendingCall {
  resolve: (value: unknown) => void;
  reject: (err: SqlightEngineError) => void;
}

interface LastOpenMeta {
  readonly filePath: string;
  readonly cacheSizeMB: number;
  readonly foreignKeysEnabled: boolean;
  readonly readonly: boolean;
  readonly isEncrypted: boolean;
}

const ALLOWED_WORKER_ENV_KEYS = [
  'PATH',
  'HOME',
  'USERPROFILE',
  'TMPDIR',
  'TEMP',
  'TMP',
  'SYSTEMROOT',
  'COMSPEC',
  'WINDIR',
  'LANG',
  'LC_ALL',
  'NODE_ENV',
  'ELECTRON_RUN_AS_NODE',
] as const;

/**
 * Builds a minimal environment for the forked SQLite child process so unrelated
 * host environment variables (API tokens, cloud credentials, SSH vars) are never exposed
 * to the native SQLite runtime.
 */
export function buildMinimalWorkerEnv(
  sourceEnv: NodeJS.ProcessEnv = process.env
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of ALLOWED_WORKER_ENV_KEYS) {
    const val = sourceEnv[key];
    if (val !== undefined) {
      env[key] = val;
    }
  }
  // VS Code's Extension Host runs on Electron's binary; ensure forked workers stay in Node mode.
  if (process.versions.electron || sourceEnv.ELECTRON_RUN_AS_NODE) {
    env.ELECTRON_RUN_AS_NODE = '1';
  }
  return env;
}

/**
 * Extension-host RPC client managing a dedicated, OS-isolated SQLite child process per database.
 * - Keeps all disk I/O, decryption, and native C/C++ SQLite execution out of the Extension Host process.
 * - Never retains plaintext passphrases in Extension Host memory.
 * - Supports hard query cancellation via SIGKILL + clean child respawn.
 */
export class DbClient {
  private child: ChildProcess | null = null;
  private readonly workerScriptPath: string;
  private readonly pending = new Map<string, PendingCall>();
  private nextId = 1;
  private lastOpenMeta: LastOpenMeta | null = null;
  private disposed = false;

  constructor(workerScriptPath?: string) {
    this.workerScriptPath = workerScriptPath ?? path.join(__dirname, 'dbWorker.js');
  }

  /**
   * Returns the OS process ID of the active isolated SQLite child process, or `null` if none is running.
   */
  getWorkerPid(): number | null {
    return this.child?.pid ?? null;
  }

  private ensureChild(): ChildProcess {
    if (this.disposed) {
      throw new SqlightEngineError('INTERNAL_ERROR', 'Database client has been closed.');
    }
    if (this.child && this.child.connected && !this.child.killed) {
      return this.child;
    }

    const child = fork(this.workerScriptPath, [], {
      execArgv: [],
      env: buildMinimalWorkerEnv(),
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      serialization: 'advanced',
    });

    child.on('message', (msg: WorkerEnvelopeResponse) => {
      if (!msg || typeof msg.id !== 'string') {
        return;
      }
      const entry = this.pending.get(msg.id);
      if (!entry) {
        return;
      }
      this.pending.delete(msg.id);
      if (msg.ok) {
        entry.resolve(msg.data);
      } else {
        const err = msg.error;
        entry.reject(
          new SqlightEngineError(
            err?.code ?? 'INTERNAL_ERROR',
            err?.message ?? 'Unknown database worker error.',
            err?.details
          )
        );
      }
    });

    child.on('error', (err) => {
      this.rejectAllPending(
        new SqlightEngineError('INTERNAL_ERROR', `Database worker crashed: ${err.message}`)
      );
      if (this.child === child) {
        this.child = null;
      }
    });

    child.on('exit', (code, signal) => {
      if (this.child === child) {
        this.child = null;
      }
      if (code !== 0 || signal !== null) {
        this.rejectAllPending(
          new SqlightEngineError('QUERY_CANCELLED', 'Database operation was cancelled.')
        );
      }
    });

    this.child = child;
    return child;
  }

  private rejectAllPending(err: SqlightEngineError): void {
    for (const [, entry] of this.pending) {
      entry.reject(err);
    }
    this.pending.clear();
  }

  private call<T extends WorkerRequest['type']>(
    request: Extract<WorkerRequest, { type: T }>
  ): Promise<WorkerResponseMap[T]> {
    const child = this.ensureChild();
    const id = String(this.nextId++);
    return new Promise<WorkerResponseMap[T]>((resolve, reject) => {
      this.pending.set(id, {
        resolve: (value) => resolve(value as WorkerResponseMap[T]),
        reject,
      });
      const envelope: WorkerEnvelopeRequest = { id, request };
      child.send(envelope, (sendErr) => {
        if (sendErr) {
          this.pending.delete(id);
          reject(new SqlightEngineError('INTERNAL_ERROR', `Worker IPC failed: ${sendErr.message}`));
        }
      });
    });
  }

  async open(options: {
    filePath: string;
    cacheSizeMB: number;
    foreignKeysEnabled: boolean;
    readonly?: boolean;
    encryption?: DatabaseEncryptionConfig;
  }): Promise<DatabaseSchema> {
    const schema = await this.call({
      type: 'open',
      filePath: options.filePath,
      cacheSizeMB: options.cacheSizeMB,
      foreignKeysEnabled: options.foreignKeysEnabled,
      readonly: options.readonly,
      encryption: options.encryption,
    });
    // Store only non-secret connection metadata; never retain plaintext passphrases in memory.
    this.lastOpenMeta = {
      filePath: options.filePath,
      cacheSizeMB: options.cacheSizeMB,
      foreignKeysEnabled: options.foreignKeysEnabled,
      readonly: Boolean(options.readonly),
      isEncrypted: schema.isEncrypted,
    };
    return schema;
  }

  getSchema(): Promise<DatabaseSchema> {
    return this.call({ type: 'getSchema' });
  }

  getTableCount(tableName: string): Promise<{ tableName: string; count: number }> {
    return this.call({ type: 'getTableCount', tableName });
  }

  fetchRows(payload: FetchRowsRequest): Promise<FetchRowsResponse> {
    return this.call({ type: 'fetchRows', payload });
  }

  getCellValue(tableName: string, columnName: string, rowId: RowIdentifier): Promise<CellValue> {
    return this.call({ type: 'getCellValue', tableName, columnName, rowId });
  }

  exportCellValue(options: {
    tableName: string;
    columnName: string;
    rowId: RowIdentifier;
    destPath: string;
  }): Promise<{ destPath: string; byteLength: number }> {
    return this.call({
      type: 'exportCellValue',
      tableName: options.tableName,
      columnName: options.columnName,
      rowId: options.rowId,
      destPath: options.destPath,
    });
  }

  lookupForeignKey(payload: RelatedRecordRequest): Promise<RelatedRecordResult> {
    return this.call({ type: 'lookupForeignKey', payload });
  }

  analyzeDeleteImpact(
    tableName: string,
    rowIds: readonly RowIdentifier[]
  ): Promise<DeleteImpactAnalysis> {
    return this.call({ type: 'analyzeDeleteImpact', tableName, rowIds });
  }

  applyChanges(operations: readonly StagedOperation[]): Promise<{ applied: number; schema: DatabaseSchema }> {
    return this.call({ type: 'applyChanges', operations });
  }

  executeQuery(sql: string, maxRows = 1000, offset = 0): Promise<QueryResult> {
    return this.call({ type: 'executeQuery', sql, maxRows, offset });
  }

  explainQuery(sql: string): Promise<QueryResult> {
    return this.call({ type: 'explainQuery', sql });
  }

  async setForeignKeys(enabled: boolean): Promise<{ enabled: boolean }> {
    const res = await this.call({ type: 'setForeignKeys', enabled });
    if (this.lastOpenMeta) {
      this.lastOpenMeta = { ...this.lastOpenMeta, foreignKeysEnabled: res.enabled };
    }
    return res;
  }

  backupTo(destPath: string): Promise<{ destPath: string }> {
    return this.call({ type: 'backupTo', destPath });
  }

  exportTable(options: {
    tableName: string;
    destPath: string;
    format: 'csv' | 'json';
    sort?: SortSpec | null;
    neutralizeFormulas?: boolean;
  }): Promise<{ tableName: string; destPath: string; rowCount: number }> {
    return this.call({
      type: 'exportTable',
      tableName: options.tableName,
      destPath: options.destPath,
      format: options.format,
      sort: options.sort,
      neutralizeFormulas: options.neutralizeFormulas,
    });
  }

  private terminateChild(child: ChildProcess | null): Promise<void> {
    if (!child || child.exitCode !== null || child.signalCode !== null) {
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(done, 1500);
      child.once('exit', done);
      try {
        child.kill('SIGKILL');
      } catch {
        done();
      }
    });
  }

  /**
   * Immediately terminates the isolated SQLite child process to cancel a runaway query.
   * - For plaintext databases, transparently reopens on a fresh child process.
   * - For encrypted databases, optionally consults `resolveEncryption` (e.g., OS Keychain).
   *   If no saved credential exists, leaves the session closed (`locked: true`) so passphrases
   *   are never retained in Extension Host memory.
   */
  async cancelActiveQuery(
    resolveEncryption?: () => Promise<DatabaseEncryptionConfig | null>
  ): Promise<{ reopened: boolean; locked: boolean }> {
    const current = this.child;
    this.child = null;
    this.rejectAllPending(
      new SqlightEngineError('QUERY_CANCELLED', 'Query cancelled by user.')
    );
    await this.terminateChild(current);

    if (!this.lastOpenMeta || this.disposed) {
      return { reopened: false, locked: false };
    }

    if (this.lastOpenMeta.isEncrypted) {
      const encryption = resolveEncryption ? await resolveEncryption() : null;
      if (!encryption) {
        return { reopened: false, locked: true };
      }
      await this.open({
        filePath: this.lastOpenMeta.filePath,
        cacheSizeMB: this.lastOpenMeta.cacheSizeMB,
        foreignKeysEnabled: this.lastOpenMeta.foreignKeysEnabled,
        readonly: this.lastOpenMeta.readonly,
        encryption,
      });
      return { reopened: true, locked: false };
    }

    await this.open({
      filePath: this.lastOpenMeta.filePath,
      cacheSizeMB: this.lastOpenMeta.cacheSizeMB,
      foreignKeysEnabled: this.lastOpenMeta.foreignKeysEnabled,
      readonly: this.lastOpenMeta.readonly,
    });
    return { reopened: true, locked: false };
  }

  async close(): Promise<void> {
    this.disposed = true;
    const current = this.child;
    this.child = null;
    this.rejectAllPending(new SqlightEngineError('INTERNAL_ERROR', 'Connection closed.'));
    await this.terminateChild(current);
    this.lastOpenMeta = null;
  }
}
