// SPDX-License-Identifier: AGPL-3.0-or-later
import path from 'node:path';
import * as vscode from 'vscode';
import { DbClient } from '../database/dbClient';
import { SqlightEngineError } from '../database/dbEngine';
import { getExtensionSettings } from './settings';
import type { SecretManager } from './secretManager';
import type { DatabaseEncryptionConfig, DatabaseSchema } from '../shared/types';

export interface DatabaseSession {
  readonly filePath: string;
  readonly uri: vscode.Uri;
  readonly client: DbClient;
  locked: boolean;
  readonly: boolean;
  schema: DatabaseSchema | null;
}

/**
 * Coordinates open isolated SQLite database sessions across the Custom Editor,
 * Sidebar TreeView, and native `.sql` file runner, enforcing VS Code Workspace Trust.
 */
export class ConnectionManager implements vscode.Disposable {
  private readonly sessions = new Map<string, DatabaseSession>();
  private activeFilePath: string | null = null;
  private readonly workerScriptPath: string;

  private readonly onDidChangeEmitter = new vscode.EventEmitter<void>();
  readonly onDidChange = this.onDidChangeEmitter.event;

  private readonly onDidUpdateSchemaEmitter = new vscode.EventEmitter<{
    filePath: string;
    schema: DatabaseSchema;
  }>();
  readonly onDidUpdateSchema = this.onDidUpdateSchemaEmitter.event;

  private readonly onDidLockEmitter = new vscode.EventEmitter<{
    filePath: string;
    reason?: string;
  }>();
  readonly onDidLock = this.onDidLockEmitter.event;

  constructor(
    extensionUri: vscode.Uri,
    private readonly secretManager: SecretManager
  ) {
    this.workerScriptPath = vscode.Uri.joinPath(extensionUri, 'dist', 'dbWorker.js').fsPath;
  }

  private normalize(filePath: string): string {
    return path.resolve(filePath);
  }

  getAllSessions(): DatabaseSession[] {
    return [...this.sessions.values()];
  }

  getSession(filePath: string): DatabaseSession | undefined {
    return this.sessions.get(this.normalize(filePath));
  }

  getActiveSession(): DatabaseSession | undefined {
    if (this.activeFilePath) {
      const active = this.sessions.get(this.activeFilePath);
      if (active) {
        return active;
      }
    }
    const first = this.sessions.values().next();
    return first.done ? undefined : first.value;
  }

  setActiveDatabase(filePath: string): void {
    const key = this.normalize(filePath);
    if (this.sessions.has(key)) {
      this.activeFilePath = key;
      this.onDidChangeEmitter.fire();
    }
  }

  /**
   * Opens or reuses a database session.
   * - In untrusted workspaces, opens Read-Only and skips automatic Keychain unlock.
   * - In trusted workspaces, attempts automatic unlock if saved Keychain credentials exist.
   */
  async openOrGet(uri: vscode.Uri): Promise<DatabaseSession> {
    const key = this.normalize(uri.fsPath);
    const existing = this.sessions.get(key);
    if (existing) {
      this.activeFilePath = key;
      this.onDidChangeEmitter.fire();
      return existing;
    }

    const client = new DbClient(this.workerScriptPath);
    const settings = getExtensionSettings();
    const isTrusted = vscode.workspace.isTrusted;
    const readonly = !isTrusted;

    const session: DatabaseSession = {
      filePath: key,
      uri,
      client,
      locked: false,
      readonly,
      schema: null,
    };

    const savedCreds = isTrusted ? await this.secretManager.get(key) : null;

    try {
      session.schema = await client.open({
        filePath: key,
        cacheSizeMB: settings.cacheSizeMB,
        foreignKeysEnabled: settings.enableForeignKeysByDefault,
        readonly,
        encryption: savedCreds ?? undefined,
      });
      session.locked = false;
    } catch (err) {
      if (
        err instanceof SqlightEngineError &&
        (err.code === 'ENCRYPTED_DB_REQUIRED' || err.code === 'INVALID_PASSPHRASE')
      ) {
        session.locked = true;
        session.schema = null;
      } else {
        await client.close();
        throw err;
      }
    }

    this.sessions.set(key, session);
    this.activeFilePath = key;
    this.onDidChangeEmitter.fire();
    return session;
  }

  /**
   * Unlocks an encrypted database session with user-provided cipher settings & passphrase.
   */
  async unlock(
    filePath: string,
    config: DatabaseEncryptionConfig,
    rememberInKeychain: boolean
  ): Promise<DatabaseSchema> {
    const key = this.normalize(filePath);
    const session = this.sessions.get(key);
    if (!session) {
      throw new SqlightEngineError('NOT_FOUND', 'Database session is not open.');
    }

    const settings = getExtensionSettings();
    const readonly = !vscode.workspace.isTrusted || session.readonly;
    const schema = await session.client.open({
      filePath: key,
      cacheSizeMB: settings.cacheSizeMB,
      foreignKeysEnabled: settings.enableForeignKeysByDefault,
      readonly,
      encryption: config,
    });

    session.locked = false;
    session.readonly = readonly;
    session.schema = schema;

    if (rememberInKeychain) {
      await this.secretManager.save(key, config);
    }

    this.onDidChangeEmitter.fire();
    this.onDidUpdateSchemaEmitter.fire({ filePath: key, schema });
    return schema;
  }

  /**
   * Toggles Read-Only mode for an open database session.
   * Requires Workspace Trust to switch into read-write mode.
   */
  async setReadOnly(filePath: string, readonly: boolean): Promise<{ readonly: boolean; locked: boolean; schema: DatabaseSchema | null }> {
    const key = this.normalize(filePath);
    const session = this.sessions.get(key);
    if (!session) {
      throw new SqlightEngineError('NOT_FOUND', 'Database session is not open.');
    }
    if (!readonly && !vscode.workspace.isTrusted) {
      throw new SqlightEngineError(
        'DATABASE_READONLY',
        'Trust this workspace before switching out of Read-Only mode.'
      );
    }
    if (session.readonly === readonly) {
      return { readonly: session.readonly, locked: session.locked, schema: session.schema };
    }

    const settings = getExtensionSettings();
    const wasEncrypted = session.schema?.isEncrypted ?? false;

    if (wasEncrypted) {
      const savedCreds = vscode.workspace.isTrusted ? await this.secretManager.get(key) : null;
      if (!savedCreds) {
        // Zero passphrase retention: re-lock so the user can re-enter credentials in the new mode.
        await session.client.cancelActiveQuery();
        session.readonly = readonly;
        session.locked = true;
        session.schema = null;
        this.onDidLockEmitter.fire({
          filePath: key,
          reason: `Re-enter your passphrase to reopen in ${readonly ? 'Read-Only' : 'Read-Write'} mode.`,
        });
        this.onDidChangeEmitter.fire();
        return { readonly, locked: true, schema: null };
      }
      const schema = await session.client.open({
        filePath: key,
        cacheSizeMB: settings.cacheSizeMB,
        foreignKeysEnabled: session.schema?.foreignKeysEnabled ?? settings.enableForeignKeysByDefault,
        readonly,
        encryption: savedCreds,
      });
      session.readonly = readonly;
      session.schema = schema;
      this.onDidChangeEmitter.fire();
      this.onDidUpdateSchemaEmitter.fire({ filePath: key, schema });
      return { readonly, locked: false, schema };
    }

    const schema = await session.client.open({
      filePath: key,
      cacheSizeMB: settings.cacheSizeMB,
      foreignKeysEnabled: session.schema?.foreignKeysEnabled ?? settings.enableForeignKeysByDefault,
      readonly,
    });
    session.readonly = readonly;
    session.schema = schema;
    this.onDidChangeEmitter.fire();
    this.onDidUpdateSchemaEmitter.fire({ filePath: key, schema });
    return { readonly, locked: false, schema };
  }

  /**
   * Hard-cancels an active query by terminating the isolated child process.
   * For non-Keychain encrypted databases, leaves the session locked rather than retaining
   * passphrases in Extension Host memory.
   */
  async cancelActiveQuery(filePath: string): Promise<{ reopened: boolean; locked: boolean }> {
    const key = this.normalize(filePath);
    const session = this.sessions.get(key);
    if (!session) {
      return { reopened: false, locked: false };
    }

    const result = await session.client.cancelActiveQuery(() =>
      vscode.workspace.isTrusted ? this.secretManager.get(key) : Promise.resolve(null)
    );

    if (result.locked) {
      session.locked = true;
      session.schema = null;
      this.onDidLockEmitter.fire({
        filePath: key,
        reason: 'Operation cancelled. Re-enter your passphrase to unlock this encrypted database.',
      });
      this.onDidChangeEmitter.fire();
    }

    return result;
  }

  async refreshSchema(filePath: string): Promise<DatabaseSchema> {
    const key = this.normalize(filePath);
    const session = this.sessions.get(key);
    if (!session || session.locked) {
      throw new SqlightEngineError('NOT_FOUND', 'Database is not open or is still locked.');
    }
    const schema = await session.client.getSchema();
    session.schema = schema;
    this.onDidChangeEmitter.fire();
    this.onDidUpdateSchemaEmitter.fire({ filePath: key, schema });
    return schema;
  }

  notifySchema(filePath: string, schema: DatabaseSchema): void {
    const key = this.normalize(filePath);
    const session = this.sessions.get(key);
    if (session) {
      session.schema = schema;
      this.onDidChangeEmitter.fire();
      this.onDidUpdateSchemaEmitter.fire({ filePath: key, schema });
    }
  }

  async close(filePath: string): Promise<void> {
    const key = this.normalize(filePath);
    const session = this.sessions.get(key);
    if (!session) {
      return;
    }
    this.sessions.delete(key);
    if (this.activeFilePath === key) {
      const next = this.sessions.keys().next();
      this.activeFilePath = next.done ? null : next.value;
    }
    await session.client.close();
    this.onDidChangeEmitter.fire();
  }

  dispose(): void {
    for (const session of this.sessions.values()) {
      void session.client.close();
    }
    this.sessions.clear();
    this.onDidChangeEmitter.dispose();
    this.onDidUpdateSchemaEmitter.dispose();
    this.onDidLockEmitter.dispose();
  }
}
