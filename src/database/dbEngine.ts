// SPDX-License-Identifier: AGPL-3.0-or-later
import fs from 'node:fs';
import Database from 'better-sqlite3-multiple-ciphers';
import {
  applyEncryptionConfig,
  CipherConfigValidationError,
  isLikelyEncryptedFile,
} from './cipherConfig';
import { inspectDatabaseSchema } from './schemaInspector';
import {
  buildFetchRowsQuery,
  buildForeignKeyLookupQuery,
  buildStagedMutation,
  buildWhereFromRowId,
  previewProjectionToCellValue,
  rawValueToCellValue,
} from './sqlBuilder';
import { escapeCsvCell } from '../shared/exportSafety';
import { cellValueToInput, quoteIdent, serializeRowIdentifier } from '../shared/sqlIdentifiers';

/** Maximum inline byte/character size fetched by `getCellValue` (1 MB) to prevent OOM. */
export const MAX_INSPECT_CELL_BYTES = 1 * 1024 * 1024;
/** Chunk size used when streaming oversized BLOB/TEXT cells to disk. */
const CELL_EXPORT_CHUNK_BYTES = 1 * 1024 * 1024;
import type {
  CellInputValue,
  CellValue,
  CipherProfile,
  DatabaseEncryptionConfig,
  DatabaseSchema,
  DeleteImpactAnalysis,
  DeleteImpactGroup,
  FetchRowsRequest,
  FetchRowsResponse,
  QueryResult,
  RelatedRecordRequest,
  RelatedRecordResult,
  RelationshipEdge,
  RowIdentifier,
  SortSpec,
  SqlightErrorCode,
  SqlightErrorPayload,
  StagedOperation,
  TableRow,
  TableSchema,
} from '../shared/types';

export class SqlightEngineError extends Error {
  readonly code: SqlightErrorCode;
  readonly details?: string;

  constructor(code: SqlightErrorCode, message: string, details?: string) {
    super(message);
    this.name = 'SqlightEngineError';
    this.code = code;
    this.details = details;
  }

  toPayload(): SqlightErrorPayload {
    return {
      code: this.code,
      message: this.message,
      details: this.details,
    };
  }
}

/**
 * Maps native SQLite errors into structured, actionable `SqlightEngineError` payloads.
 */
export function mapSqliteError(err: unknown, fallbackCode: SqlightErrorCode = 'INTERNAL_ERROR'): SqlightEngineError {
  if (err instanceof SqlightEngineError) {
    return err;
  }
  if (err instanceof CipherConfigValidationError) {
    return new SqlightEngineError('VALIDATION_ERROR', err.message);
  }
  const e = err as { code?: string; message?: string };
  const rawCode = e?.code ?? '';
  const msg = e?.message ?? String(err);

  if (rawCode === 'SQLITE_NOTADB' || /file is not a database/i.test(msg)) {
    return new SqlightEngineError(
      'INVALID_PASSPHRASE',
      'Could not decrypt database. Check your passphrase and cipher settings.',
      msg
    );
  }
  if (rawCode.startsWith('SQLITE_CONSTRAINT')) {
    return new SqlightEngineError('CONSTRAINT_VIOLATION', `Constraint violation: ${msg}`, rawCode);
  }
  if (rawCode === 'SQLITE_BUSY' || rawCode === 'SQLITE_LOCKED') {
    return new SqlightEngineError(
      'DATABASE_LOCKED',
      'Database is currently locked by another process. Please retry.',
      msg
    );
  }
  if (rawCode === 'SQLITE_READONLY') {
    return new SqlightEngineError(
      'DATABASE_READONLY',
      'Database file is read-only and cannot be modified.',
      msg
    );
  }
  return new SqlightEngineError(fallbackCode, msg, rawCode || undefined);
}

/**
 * Extracts row identifier from a preview-projected row.
 */
function extractRowIdentifier(
  table: TableSchema,
  rawRow: Record<string, unknown>,
  cells: readonly CellValue[]
): RowIdentifier | null {
  if (table.type === 'view') {
    return null;
  }
  if (!table.withoutRowId && rawRow.__sqlight_rowid !== undefined && rawRow.__sqlight_rowid !== null) {
    return { kind: 'rowid', rowid: String(rawRow.__sqlight_rowid) };
  }
  if (table.primaryKeyColumns.length > 0) {
    const values: Record<string, CellInputValue> = {};
    for (const pkCol of table.primaryKeyColumns) {
      const colIdx = table.columns.findIndex((c) => c.name === pkCol);
      if (colIdx >= 0) {
        values[pkCol] = cellValueToInput(cells[colIdx]);
      }
    }
    return { kind: 'pk', values };
  }
  return null;
}

/**
 * Core disk-backed SQLite database engine running inside the isolated database child process.
 * Uses direct page-level I/O with bounded cache memory, supporting arbitrary database sizes
 * and multi-cipher encrypted databases.
 */
export class SqlightDatabaseEngine {
  private db: Database.Database | null = null;
  private filePath = '';
  private isEncrypted = false;
  private cipherUsed: CipherProfile | null = null;
  private readonly = false;
  private schemaCache: DatabaseSchema | null = null;

  open(options: {
    filePath: string;
    cacheSizeMB: number;
    foreignKeysEnabled: boolean;
    readonly?: boolean;
    encryption?: DatabaseEncryptionConfig;
  }): DatabaseSchema {
    this.close();

    if (!options.filePath || options.filePath.startsWith('file:')) {
      throw new SqlightEngineError(
        'VALIDATION_ERROR',
        'Database path must be a local filesystem path (SQLite URI filenames are not allowed).'
      );
    }

    const looksEncrypted = isLikelyEncryptedFile(options.filePath);
    if (looksEncrypted && !options.encryption) {
      throw new SqlightEngineError(
        'ENCRYPTED_DB_REQUIRED',
        'This database appears to be encrypted. Enter the passphrase and cipher profile to unlock it.'
      );
    }

    const openReadonly = Boolean(options.readonly);
    let db: Database.Database | null = null;
    try {
      db = new Database(options.filePath, {
        readonly: openReadonly,
        fileMustExist: true,
        timeout: 5000,
      });

      if (options.encryption) {
        applyEncryptionConfig(db, options.encryption, openReadonly);
      }

      // Hardened SQLite defaults for safely inspecting untrusted schemas and database files.
      db.pragma('trusted_schema = OFF');
      db.pragma('cell_size_check = ON');

      // Bounded page cache (negative value = kibibytes). Ensures predictable RAM even on multi-GB DBs.
      const cacheKiB = Math.max(8, Math.min(1024, Math.trunc(options.cacheSizeMB))) * 1024;
      db.pragma(`cache_size = -${cacheKiB}`);
      db.pragma(`foreign_keys = ${options.foreignKeysEnabled ? 'ON' : 'OFF'}`);

      // Verify the database header & decryption key immediately.
      db.prepare('SELECT count(*) FROM sqlite_master').get();

      this.db = db;
      this.filePath = options.filePath;
      this.isEncrypted = looksEncrypted || Boolean(options.encryption);
      this.cipherUsed = options.encryption?.cipher ?? null;
      this.readonly = openReadonly;
      this.schemaCache = inspectDatabaseSchema(db, {
        filePath: this.filePath,
        isEncrypted: this.isEncrypted,
        cipherUsed: this.cipherUsed,
        readonly: this.readonly,
      });
      return this.schemaCache;
    } catch (err) {
      if (db) {
        try {
          db.close();
        } catch {
          // Ignore close error
        }
      }
      throw mapSqliteError(err);
    }
  }

  private requireDb(): Database.Database {
    if (!this.db) {
      throw new SqlightEngineError('NOT_FOUND', 'No database is currently open.');
    }
    return this.db;
  }

  getSchema(forceRefresh = true): DatabaseSchema {
    const db = this.requireDb();
    if (forceRefresh || !this.schemaCache) {
      this.schemaCache = inspectDatabaseSchema(db, {
        filePath: this.filePath,
        isEncrypted: this.isEncrypted,
        cipherUsed: this.cipherUsed,
        readonly: this.readonly,
      });
    }
    return this.schemaCache;
  }

  private getTableSchema(tableName: string): TableSchema {
    const schema = this.getSchema(false);
    const found =
      schema.tables.find((t) => t.name === tableName) ??
      schema.views.find((v) => v.name === tableName);
    if (!found) {
      const refreshed = this.getSchema(true);
      const retry =
        refreshed.tables.find((t) => t.name === tableName) ??
        refreshed.views.find((v) => v.name === tableName);
      if (!retry) {
        throw new SqlightEngineError('NOT_FOUND', `Table or view "${tableName}" not found.`);
      }
      return retry;
    }
    return found;
  }

  getTableCount(tableName: string): { tableName: string; count: number } {
    const db = this.requireDb();
    const table = this.getTableSchema(tableName);
    try {
      const row = db
        .prepare(`SELECT COUNT(*) AS cnt FROM ${quoteIdent(table.name)}`)
        .get() as { cnt: number };
      return { tableName: table.name, count: Number(row.cnt) };
    } catch (err) {
      throw mapSqliteError(err);
    }
  }

  fetchRows(req: FetchRowsRequest): FetchRowsResponse {
    const db = this.requireDb();
    const table = this.getTableSchema(req.tableName);
    const start = performance.now();

    try {
      const { sql, params } = buildFetchRowsQuery(table, {
        page: req.page,
        pageSize: req.pageSize,
        sort: req.sort,
        filter: req.filter,
        filters: req.filters,
      });

      const stmt = db.prepare(sql);
      stmt.safeIntegers(true);
      const rawRows = stmt.all(...params) as Record<string, unknown>[];

      const hasMore = rawRows.length > req.pageSize;
      const pageRows = hasMore ? rawRows.slice(0, req.pageSize) : rawRows;

      const rows: TableRow[] = pageRows.map((rawRow) => {
        const cells = table.columns.map((_, idx) => previewProjectionToCellValue(rawRow, idx));
        const rowId = extractRowIdentifier(table, rawRow, cells);
        return { rowId, cells };
      });

      return {
        tableName: table.name,
        columns: table.columns,
        rows,
        page: req.page,
        pageSize: req.pageSize,
        hasMore,
        totalCount: table.estimatedRowCount,
        durationMs: Math.round((performance.now() - start) * 100) / 100,
      };
    } catch (err) {
      throw mapSqliteError(err);
    }
  }

  getCellValue(tableName: string, columnName: string, rowId: RowIdentifier): CellValue {
    const db = this.requireDb();
    const table = this.getTableSchema(tableName);
    if (!table.columns.some((c) => c.name === columnName)) {
      throw new SqlightEngineError('NOT_FOUND', `Column "${columnName}" not found on "${tableName}".`);
    }

    try {
      const colSql = quoteIdent(columnName);
      const where = buildWhereFromRowId(table, rowId);
      const stmt = db.prepare(
        `SELECT
           typeof(${colSql}) AS "__t",
           CASE
             WHEN typeof(${colSql}) = 'blob' THEN substr(${colSql}, 1, ${MAX_INSPECT_CELL_BYTES})
             WHEN typeof(${colSql}) = 'text' AND octet_length(${colSql}) > ${MAX_INSPECT_CELL_BYTES} THEN substr(${colSql}, 1, ${MAX_INSPECT_CELL_BYTES})
             ELSE ${colSql}
           END AS "__val",
           CASE
             WHEN typeof(${colSql}) = 'blob' THEN length(${colSql})
             WHEN typeof(${colSql}) = 'text' THEN octet_length(${colSql})
             ELSE NULL
           END AS "__len"
         FROM ${quoteIdent(table.name)}
         WHERE ${where.sql}
         LIMIT 1`
      );
      stmt.safeIntegers(true);
      const row = stmt.get(...where.params) as
        | { __t: string; __val: unknown; __len: bigint | number | null }
        | undefined;
      if (!row) {
        throw new SqlightEngineError('NOT_FOUND', 'Record no longer exists.');
      }

      const raw = row.__val;
      if (row.__t === 'null' || raw === null || raw === undefined) {
        return { kind: 'null' };
      }
      if (row.__t === 'integer' || typeof raw === 'bigint') {
        return { kind: 'integer', value: String(raw) };
      }
      if (row.__t === 'real' || typeof raw === 'number') {
        return { kind: 'real', value: Number(raw) };
      }
      if (row.__t === 'blob' || Buffer.isBuffer(raw) || raw instanceof Uint8Array) {
        const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw as Uint8Array);
        const totalBytes = row.__len !== null && row.__len !== undefined ? Number(row.__len) : buf.byteLength;
        const truncated = totalBytes > MAX_INSPECT_CELL_BYTES;
        return {
          kind: 'blob',
          previewHex: buf.subarray(0, MAX_INSPECT_CELL_BYTES).toString('hex').toUpperCase(),
          byteLength: totalBytes,
          truncated,
        };
      }
      let str = String(raw);
      const totalBytes =
        row.__len !== null && row.__len !== undefined
          ? Number(row.__len)
          : Buffer.byteLength(str, 'utf8');
      let truncated = totalBytes > MAX_INSPECT_CELL_BYTES;
      // Enforce strict UTF-8 byte cap even for multi-byte characters.
      if (Buffer.byteLength(str, 'utf8') > MAX_INSPECT_CELL_BYTES) {
        str = Buffer.from(str, 'utf8').subarray(0, MAX_INSPECT_CELL_BYTES).toString('utf8');
        truncated = true;
      }
      return {
        kind: 'text',
        value: str,
        truncated,
        byteLength: totalBytes,
      };
    } catch (err) {
      throw mapSqliteError(err);
    }
  }

  /**
   * Streams the full untruncated value of a single cell directly from SQLite to `destPath`
   * in bounded chunks (1 MB) with restrictive permissions (`0o600`), preventing OOM on huge cells.
   */
  async exportCellValue(options: {
    tableName: string;
    columnName: string;
    rowId: RowIdentifier;
    destPath: string;
  }): Promise<{ destPath: string; byteLength: number }> {
    const db = this.requireDb();
    const table = this.getTableSchema(options.tableName);
    if (!table.columns.some((c) => c.name === options.columnName)) {
      throw new SqlightEngineError(
        'NOT_FOUND',
        `Column "${options.columnName}" not found on "${options.tableName}".`
      );
    }

    const colSql = quoteIdent(options.columnName);
    const tableSql = quoteIdent(table.name);
    const where = buildWhereFromRowId(table, options.rowId);

    const metaStmt = db.prepare(
      `SELECT
         typeof(${colSql}) AS "__t",
         CASE
           WHEN typeof(${colSql}) IN ('blob', 'text') THEN length(${colSql})
           ELSE NULL
         END AS "__charLen"
       FROM ${tableSql}
       WHERE ${where.sql}
       LIMIT 1`
    );
    metaStmt.safeIntegers(true);
    const meta = metaStmt.get(...where.params) as
      | { __t: string; __charLen: bigint | number | null }
      | undefined;
    if (!meta) {
      throw new SqlightEngineError('NOT_FOUND', 'Record no longer exists.');
    }

    const stream = fs.createWriteStream(options.destPath, { mode: 0o600 });
    const writeChunk = (chunk: Buffer | string): Promise<void> =>
      new Promise((resolve, reject) => {
        if (stream.write(chunk)) {
          resolve();
        } else {
          const onDrain = () => {
            stream.off('error', onError);
            resolve();
          };
          const onError = (err: Error) => {
            stream.off('drain', onDrain);
            reject(err);
          };
          stream.once('drain', onDrain);
          stream.once('error', onError);
        }
      });

    const closeStream = (): Promise<void> =>
      new Promise((resolve, reject) => {
        stream.once('finish', resolve);
        stream.once('error', reject);
        stream.end();
      });

    let totalBytesWritten = 0;
    try {
      if (meta.__t === 'null') {
        await closeStream();
        return { destPath: options.destPath, byteLength: 0 };
      }

      if (meta.__t === 'blob' || meta.__t === 'text') {
        const totalUnits = Number(meta.__charLen ?? 0);
        const chunkStmt = db.prepare(
          `SELECT substr(${colSql}, ?, ?) AS "__chunk" FROM ${tableSql} WHERE ${where.sql} LIMIT 1`
        );
        for (let offset = 1; offset <= totalUnits; offset += CELL_EXPORT_CHUNK_BYTES) {
          const row = chunkStmt.get(offset, CELL_EXPORT_CHUNK_BYTES, ...where.params) as
            | { __chunk: Buffer | Uint8Array | string | null }
            | undefined;
          if (!row || row.__chunk === null || row.__chunk === undefined) {
            break;
          }
          if (meta.__t === 'blob') {
            const buf = Buffer.isBuffer(row.__chunk)
              ? row.__chunk
              : Buffer.from(row.__chunk as Uint8Array);
            await writeChunk(buf);
            totalBytesWritten += buf.byteLength;
          } else {
            const buf = Buffer.from(String(row.__chunk), 'utf8');
            await writeChunk(buf);
            totalBytesWritten += buf.byteLength;
          }
        }
      } else {
        const valStmt = db.prepare(
          `SELECT ${colSql} AS "__val" FROM ${tableSql} WHERE ${where.sql} LIMIT 1`
        );
        valStmt.safeIntegers(true);
        const row = valStmt.get(...where.params) as { __val: unknown } | undefined;
        const buf = Buffer.from(String(row?.__val ?? ''), 'utf8');
        await writeChunk(buf);
        totalBytesWritten = buf.byteLength;
      }

      await closeStream();
      return { destPath: options.destPath, byteLength: totalBytesWritten };
    } catch (err) {
      stream.destroy();
      try {
        fs.unlinkSync(options.destPath);
      } catch {
        // Ignore cleanup error
      }
      throw mapSqliteError(err);
    }
  }

  lookupForeignKey(req: RelatedRecordRequest): RelatedRecordResult {
    const db = this.requireDb();
    const targetTable = this.getTableSchema(req.toTable);

    try {
      const { sql, params } = buildForeignKeyLookupQuery(targetTable, req.criteria);
      const stmt = db.prepare(sql);
      stmt.safeIntegers(true);
      const rawRows = stmt.all(...params) as Record<string, unknown>[];

      const rows: TableRow[] = rawRows.map((rawRow) => {
        const cells = targetTable.columns.map((_, idx) => previewProjectionToCellValue(rawRow, idx));
        const rowId = extractRowIdentifier(targetTable, rawRow, cells);
        return { rowId, cells };
      });

      return {
        table: targetTable,
        rows,
        criteria: req.criteria,
      };
    } catch (err) {
      throw mapSqliteError(err);
    }
  }

  /**
   * Analyzes incoming foreign key references (direct and multi-level transitive) for rows
   * scheduled for deletion, returning a table-by-table impact summary and a leaf-first
   * ordered list of delete operations that preserves PRAGMA foreign_keys = ON.
   */
  analyzeDeleteImpact(tableName: string, rowIds: readonly RowIdentifier[]): DeleteImpactAnalysis {
    const db = this.requireDb();
    const schema = this.getSchema(false);
    const rootTable = this.getTableSchema(tableName);

    const MAX_COLLECTED_ROWS = 5000;
    const incomingByTarget = new Map<string, RelationshipEdge[]>();
    for (const rel of schema.relationships) {
      const list = incomingByTarget.get(rel.toTable) ?? [];
      list.push(rel);
      incomingByTarget.set(rel.toTable, list);
    }

    const tableMap = new Map<string, TableSchema>();
    const requiredColsByTable = new Map<string, Set<string>>();
    for (const t of schema.tables) {
      tableMap.set(t.name, t);
      const reqCols = new Set<string>(t.primaryKeyColumns);
      requiredColsByTable.set(t.name, reqCols);
    }
    for (const rel of schema.relationships) {
      const toSet = requiredColsByTable.get(rel.toTable);
      if (toSet) {
        for (const col of rel.toColumns) {
          toSet.add(col);
        }
      }
      const fromSet = requiredColsByTable.get(rel.fromTable);
      if (fromSet) {
        for (const col of rel.fromColumns) {
          fromSet.add(col);
        }
      }
    }

    const getKeyColumnsForTable = (tbl: TableSchema): string[] => {
      const req = requiredColsByTable.get(tbl.name);
      if (!req || req.size === 0) {
        return [];
      }
      return tbl.columns.filter((c) => req.has(c.name)).map((c) => c.name);
    };

    const visited = new Set<string>();
    const explicitDeleteKeys = new Set<string>();
    const postOrderDeletes: Array<Extract<StagedOperation, { kind: 'delete' }>> = [];
    const groupAccum = new Map<
      string,
      {
        tableName: string;
        viaRelationship: string;
        onDeleteAction: string;
        blocksDelete: boolean;
        seenKeys: Set<string>;
        countedTotal: number;
        usesCountOnly: boolean;
      }
    >();
    let truncated = false;
    let opCounter = 0;

    const rawToExactInput = (raw: unknown): CellInputValue => {
      if (raw === null || raw === undefined) {
        return { kind: 'null' };
      }
      if (typeof raw === 'bigint') {
        return { kind: 'number', value: raw.toString() };
      }
      if (typeof raw === 'number') {
        return { kind: 'number', value: raw };
      }
      if (Buffer.isBuffer(raw) || raw instanceof Uint8Array) {
        const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
        return { kind: 'blob', hex: buf.toString('hex').toUpperCase() };
      }
      return { kind: 'text', value: String(raw) };
    };

    const bindFromInput = (val: CellInputValue): unknown => {
      if (val.kind === 'null') {
        return null;
      }
      if (val.kind === 'number') {
        return typeof val.value === 'string' && /^[+-]?\d+$/.test(val.value)
          ? BigInt(val.value)
          : Number(val.value);
      }
      if (val.kind === 'blob') {
        return Buffer.from(val.hex, 'hex');
      }
      return val.value;
    };

    const fetchFullRowByRowId = (
      tbl: TableSchema,
      rowId: RowIdentifier
    ): { rowId: RowIdentifier; colValues: Record<string, CellInputValue> } | null => {
      const where = buildWhereFromRowId(tbl, rowId);
      const keyCols = getKeyColumnsForTable(tbl);
      if (keyCols.length === 0) {
        const exists = db
          .prepare(`SELECT 1 FROM ${quoteIdent(tbl.name)} WHERE ${where.sql} LIMIT 1`)
          .get(...where.params);
        return exists ? { rowId, colValues: Object.create(null) } : null;
      }
      const selectCols = keyCols.map(quoteIdent).join(', ');
      const stmt = db.prepare(
        `SELECT ${selectCols} FROM ${quoteIdent(tbl.name)} WHERE ${where.sql} LIMIT 1`
      );
      stmt.safeIntegers(true);
      const raw = stmt.get(...where.params) as Record<string, unknown> | undefined;
      if (!raw) {
        return null;
      }
      const colValues: Record<string, CellInputValue> = Object.create(null);
      for (const colName of keyCols) {
        colValues[colName] = rawToExactInput(raw[colName]);
      }
      return { rowId, colValues };
    };

    const buildFkWhere = (
      rel: RelationshipEdge,
      parentColValues: Readonly<Record<string, CellInputValue>>
    ): { whereSql: string; params: unknown[] } | null => {
      const whereParts: string[] = [];
      const params: unknown[] = [];

      for (let i = 0; i < rel.fromColumns.length; i++) {
        const fromCol = rel.fromColumns[i];
        const toCol = rel.toColumns[i];
        const parentVal = parentColValues[toCol];
        if (!parentVal || parentVal.kind === 'null') {
          return null;
        }
        whereParts.push(`${quoteIdent(fromCol)} = ?`);
        params.push(bindFromInput(parentVal));
      }

      return { whereSql: whereParts.join(' AND '), params };
    };

    const countReferencingRows = (
      childTable: TableSchema,
      rel: RelationshipEdge,
      parentColValues: Readonly<Record<string, CellInputValue>>
    ): number => {
      const built = buildFkWhere(rel, parentColValues);
      if (!built) {
        return 0;
      }
      const row = db
        .prepare(
          `SELECT COUNT(*) AS cnt FROM ${quoteIdent(childTable.name)} WHERE ${built.whereSql}`
        )
        .get(...built.params) as { cnt: number };
      return Number(row.cnt);
    };

    const queryReferencingRows = (
      childTable: TableSchema,
      rel: RelationshipEdge,
      parentColValues: Readonly<Record<string, CellInputValue>>,
      limit: number
    ): Array<{ rowId: RowIdentifier; colValues: Record<string, CellInputValue> }> => {
      const built = buildFkWhere(rel, parentColValues);
      if (!built) {
        return [];
      }

      const keyCols = getKeyColumnsForTable(childTable);
      const selectParts: string[] = [];
      if (!childTable.withoutRowId) {
        selectParts.push('"_rowid_" AS "__sqlight_rowid"');
      }
      for (const colName of keyCols) {
        selectParts.push(quoteIdent(colName));
      }
      if (selectParts.length === 0) {
        return [];
      }

      const stmt = db.prepare(
        `SELECT ${selectParts.join(', ')} FROM ${quoteIdent(childTable.name)} WHERE ${built.whereSql} LIMIT ?`
      );
      stmt.safeIntegers(true);
      const rawRows = stmt.all(...built.params, limit) as Record<string, unknown>[];

      const results: Array<{ rowId: RowIdentifier; colValues: Record<string, CellInputValue> }> = [];
      for (const rawRow of rawRows) {
        const colValues: Record<string, CellInputValue> = Object.create(null);
        for (const colName of keyCols) {
          colValues[colName] = rawToExactInput(rawRow[colName]);
        }
        let childRowId: RowIdentifier | null = null;
        if (!childTable.withoutRowId && rawRow.__sqlight_rowid !== undefined && rawRow.__sqlight_rowid !== null) {
          childRowId = { kind: 'rowid', rowid: String(rawRow.__sqlight_rowid) };
        } else if (childTable.primaryKeyColumns.length > 0) {
          const pkValues: Record<string, CellInputValue> = Object.create(null);
          for (const pkCol of childTable.primaryKeyColumns) {
            pkValues[pkCol] = colValues[pkCol] ?? { kind: 'null' };
          }
          childRowId = { kind: 'pk', values: pkValues };
        }
        if (childRowId) {
          results.push({ rowId: childRowId, colValues });
        }
      }
      return results;
    };

    const ensureGroup = (
      rel: RelationshipEdge,
      action: string,
      blocksDelete: boolean,
      usesCountOnly: boolean
    ) => {
      const groupKey = `${rel.fromTable}::${rel.fromColumns.join(',')}->${rel.toTable}.${rel.toColumns.join(',')}`;
      let group = groupAccum.get(groupKey);
      if (!group) {
        group = {
          tableName: rel.fromTable,
          viaRelationship: `${rel.fromColumns.join(', ')} → ${rel.toTable}.${rel.toColumns.join(', ')}`,
          onDeleteAction: action,
          blocksDelete,
          seenKeys: new Set<string>(),
          countedTotal: 0,
          usesCountOnly,
        };
        groupAccum.set(groupKey, group);
      }
      return group;
    };

    const visitRow = (
      tbl: TableSchema,
      rowId: RowIdentifier,
      colValues: Readonly<Record<string, CellInputValue>>,
      needsExplicitDelete: boolean
    ) => {
      const visitKey = `${tbl.name}::${serializeRowIdentifier(rowId)}`;
      if (needsExplicitDelete) {
        explicitDeleteKeys.add(visitKey);
      }
      if (visited.has(visitKey)) {
        return;
      }
      if (visited.size >= MAX_COLLECTED_ROWS) {
        truncated = true;
        return;
      }
      visited.add(visitKey);

      const incoming = incomingByTarget.get(tbl.name) ?? [];
      for (const rel of incoming) {
        const childTable = tableMap.get(rel.fromTable);
        if (!childTable) {
          continue;
        }
        const action = (rel.onDelete || 'NO ACTION').toUpperCase();
        const isSetNullOrDefault = action === 'SET NULL' || action === 'SET DEFAULT';
        const blocksDelete = !isSetNullOrDefault && action !== 'CASCADE';
        const childHasIncomingFks = (incomingByTarget.get(childTable.name)?.length ?? 0) > 0;

        // Pure SET NULL / SET DEFAULT or pure CASCADE leaf tables (with no incoming FKs)
        // are handled natively by SQLite — count them directly without emitting row deletes.
        if (isSetNullOrDefault || (!blocksDelete && !childHasIncomingFks)) {
          const cnt = countReferencingRows(childTable, rel, colValues);
          if (cnt > 0) {
            const group = ensureGroup(rel, action, false, true);
            group.countedTotal += cnt;
          }
          continue;
        }

        const remainingBudget = Math.max(1, MAX_COLLECTED_ROWS - visited.size + 1);
        const matches = queryReferencingRows(childTable, rel, colValues, remainingBudget + 1);
        if (matches.length === 0) {
          continue;
        }
        if (matches.length > remainingBudget) {
          truncated = true;
        }

        const group = ensureGroup(rel, action, blocksDelete, false);
        const boundedMatches = matches.slice(0, remainingBudget);
        for (const match of boundedMatches) {
          const matchKey = `${childTable.name}::${serializeRowIdentifier(match.rowId)}`;
          group.seenKeys.add(matchKey);
          visitRow(childTable, match.rowId, match.colValues, blocksDelete);
        }
      }

      // Emit explicit DELETE only for target rows and rows reached through blocking FK rules.
      // Post-order push guarantees every referencing descendant is deleted before its parent.
      if (explicitDeleteKeys.has(visitKey)) {
        postOrderDeletes.push({
          id: `del-cascade-${Date.now()}-${opCounter++}`,
          kind: 'delete',
          tableName: tbl.name,
          rowId,
        });
      }
    };

    try {
      for (const rowId of rowIds) {
        const fetched = fetchFullRowByRowId(rootTable, rowId);
        if (fetched) {
          visitRow(rootTable, fetched.rowId, fetched.colValues, true);
        }
      }

      const groups: DeleteImpactGroup[] = [...groupAccum.values()].map((g) => ({
        tableName: g.tableName,
        viaRelationship: g.viaRelationship,
        onDeleteAction: g.onDeleteAction,
        blocksDelete: g.blocksDelete,
        rowCount: g.usesCountOnly ? g.countedTotal : g.seenKeys.size,
      }));

      const hasBlockingReferences = groups.some((g) => g.blocksDelete);
      const explicitAssociatedCount = Math.max(0, postOrderDeletes.length - rowIds.length);
      const cascadeLeafCount = groups
        .filter((g) => g.onDeleteAction === 'CASCADE')
        .reduce((sum, g) => sum + g.rowCount, 0);
      const totalAssociatedDeletes = explicitAssociatedCount + cascadeLeafCount;

      return {
        tableName: rootTable.name,
        targetCount: rowIds.length,
        groups,
        hasBlockingReferences,
        totalAssociatedDeletes,
        truncated,
        cascadeOperations: postOrderDeletes,
      };
    } catch (err) {
      throw mapSqliteError(err);
    }
  }

  applyChanges(operations: readonly StagedOperation[]): { applied: number; schema: DatabaseSchema } {
    const db = this.requireDb();
    if (this.readonly) {
      throw new SqlightEngineError(
        'DATABASE_READONLY',
        'Database is open in Read-Only mode and cannot be modified.'
      );
    }
    if (operations.length === 0) {
      return { applied: 0, schema: this.getSchema(false) };
    }

    try {
      const runTx = db.transaction((ops: readonly StagedOperation[]) => {
        let applied = 0;
        for (const op of ops) {
          const table = this.getTableSchema(op.tableName);
          const { sql, params } = buildStagedMutation(table, op);
          const info = db.prepare(sql).run(...params);
          if (
            (op.kind === 'update' || op.kind === 'delete') &&
            op.expectedValues &&
            Object.keys(op.expectedValues).length > 0 &&
            info.changes !== 1
          ) {
            throw new SqlightEngineError(
              'CONFLICT',
              `Row in "${op.tableName}" was modified or deleted externally before commit. Refresh and retry.`
            );
          }
          applied += info.changes;
        }
        return applied;
      });

      const applied = runTx.immediate(operations);
      const schema = this.getSchema(true);
      return { applied, schema };
    } catch (err) {
      throw mapSqliteError(err);
    }
  }

  executeQuery(sql: string, maxRows = 1000, offset = 0): QueryResult {
    const db = this.requireDb();
    const trimmed = sql.trim();
    if (!trimmed) {
      throw new SqlightEngineError('VALIDATION_ERROR', 'SQL query is empty.');
    }

    const start = performance.now();
    const statements = splitSqlStatements(trimmed);
    if (statements.length === 0) {
      throw new SqlightEngineError('VALIDATION_ERROR', 'No executable SQL statements found.');
    }

    try {
      let lastResult: QueryResult = {
        sql: trimmed,
        columns: [],
        rows: [],
        rowsAffected: 0,
        lastInsertRowid: null,
        durationMs: 0,
        hasMore: false,
        isWrite: false,
        schemaChanged: false,
        sourceTable: null,
      };

      let totalChanges = 0;
      let anyWrite = false;
      let schemaChanged = false;

      for (let i = 0; i < statements.length; i++) {
        const stmtSql = statements[i];
        if (this.readonly && /^\s*(ATTACH|DETACH|VACUUM)\b/i.test(stmtSql)) {
          throw new SqlightEngineError(
            'DATABASE_READONLY',
            'ATTACH, DETACH, and VACUUM statements are disabled in Read-Only mode.'
          );
        }
        if (/^\s*(CREATE|ALTER|DROP|ATTACH|DETACH|VACUUM)\b/i.test(stmtSql)) {
          schemaChanged = true;
        }

        const stmt = db.prepare(stmtSql);
        if (this.readonly && !stmt.reader) {
          throw new SqlightEngineError(
            'DATABASE_READONLY',
            'Write statements are disabled while the database is open in Read-Only mode.'
          );
        }
        if (stmt.reader) {
          stmt.safeIntegers(true);
          stmt.raw(true);
          const colDefs = stmt.columns();
          const colNames = colDefs.map((c) => c.name);
          const sourceTables = new Set(colDefs.map((c) => c.table).filter(Boolean));
          const sourceTable = sourceTables.size === 1 ? [...sourceTables][0]! : null;

          const rows: CellValue[][] = [];
          let skipped = 0;
          let hasMore = false;

          for (const rawRow of stmt.iterate() as Iterable<unknown[]>) {
            if (skipped < offset) {
              skipped++;
              continue;
            }
            if (rows.length >= maxRows) {
              hasMore = true;
              break;
            }
            rows.push(rawRow.map(rawValueToCellValue));
          }

          lastResult = {
            sql: stmtSql,
            columns: colNames,
            rows,
            rowsAffected: totalChanges,
            lastInsertRowid: null,
            durationMs: Math.round((performance.now() - start) * 100) / 100,
            hasMore,
            isWrite: anyWrite,
            schemaChanged,
            sourceTable,
          };
        } else {
          anyWrite = true;
          const info = stmt.run();
          totalChanges += info.changes;
          lastResult = {
            sql: stmtSql,
            columns: [],
            rows: [],
            rowsAffected: totalChanges,
            lastInsertRowid:
              info.lastInsertRowid !== undefined && info.lastInsertRowid !== null
                ? String(info.lastInsertRowid)
                : null,
            durationMs: Math.round((performance.now() - start) * 100) / 100,
            hasMore: false,
            isWrite: true,
            schemaChanged,
            sourceTable: null,
          };
        }
      }

      if (schemaChanged) {
        this.schemaCache = this.getSchema(true);
      }

      return lastResult;
    } catch (err) {
      throw mapSqliteError(err);
    }
  }

  explainQuery(sql: string): QueryResult {
    const db = this.requireDb();
    const trimmed = sql.trim();
    if (!trimmed) {
      throw new SqlightEngineError('VALIDATION_ERROR', 'SQL query is empty.');
    }
    const statements = splitSqlStatements(trimmed);
    if (statements.length !== 1) {
      throw new SqlightEngineError(
        'VALIDATION_ERROR',
        'Explain Plan accepts exactly one SQL statement.'
      );
    }
    const firstStmt = statements[0];
    const explainSql = /^\s*EXPLAIN\b/i.test(firstStmt)
      ? firstStmt
      : `EXPLAIN QUERY PLAN ${firstStmt}`;

    const start = performance.now();
    try {
      const stmt = db.prepare(explainSql);
      if (!stmt.reader) {
        throw new SqlightEngineError(
          'VALIDATION_ERROR',
          'EXPLAIN statement did not produce a readable query plan.'
        );
      }
      stmt.safeIntegers(true);
      stmt.raw(true);
      const colNames = stmt.columns().map((c) => c.name);
      const rows: CellValue[][] = [];
      let hasMore = false;
      for (const rawRow of stmt.iterate() as Iterable<unknown[]>) {
        if (rows.length >= 500) {
          hasMore = true;
          break;
        }
        rows.push(rawRow.map(rawValueToCellValue));
      }
      return {
        sql: explainSql,
        columns: colNames,
        rows,
        rowsAffected: 0,
        lastInsertRowid: null,
        durationMs: Math.round((performance.now() - start) * 100) / 100,
        hasMore,
        isWrite: false,
        schemaChanged: false,
        sourceTable: null,
      };
    } catch (err) {
      throw mapSqliteError(err);
    }
  }

  setForeignKeys(enabled: boolean): { enabled: boolean } {
    const db = this.requireDb();
    db.pragma(`foreign_keys = ${enabled ? 'ON' : 'OFF'}`);
    const current = Number(db.pragma('foreign_keys', { simple: true })) === 1;
    if (this.schemaCache) {
      this.schemaCache = { ...this.schemaCache, foreignKeysEnabled: current };
    }
    return { enabled: current };
  }

  async backupTo(destPath: string): Promise<{ destPath: string }> {
    const db = this.requireDb();
    try {
      await db.backup(destPath);
      return { destPath };
    } catch (err) {
      throw mapSqliteError(err);
    }
  }

  /**
   * Streams every row of a table or view directly from SQLite to disk as CSV or JSON
   * without buffering the table in memory or truncating large TEXT/BLOB values.
   */
  async exportTable(options: {
    tableName: string;
    destPath: string;
    format: 'csv' | 'json';
    sort?: SortSpec | null;
    neutralizeFormulas?: boolean;
  }): Promise<{ tableName: string; destPath: string; rowCount: number }> {
    const db = this.requireDb();
    const table = this.getTableSchema(options.tableName);
    const colNames = table.columns.map((c) => c.name);
    const selectList = colNames.map(quoteIdent).join(', ');
    const neutralizeFormulas = options.neutralizeFormulas ?? true;

    let orderBySql = '';
    if (options.sort) {
      const colExists = table.columns.some((c) => c.name === options.sort?.column);
      if (!colExists) {
        throw new SqlightEngineError(
          'VALIDATION_ERROR',
          `Unknown sort column "${options.sort.column}" on table "${table.name}".`
        );
      }
      const dir = options.sort.direction === 'desc' ? 'DESC' : 'ASC';
      orderBySql = ` ORDER BY ${quoteIdent(options.sort.column)} ${dir}`;
    }

    const sql = `SELECT ${selectList} FROM ${quoteIdent(table.name)}${orderBySql}`;
    const stmt = db.prepare(sql);
    stmt.safeIntegers(true);
    stmt.raw(true);

    const stream = fs.createWriteStream(options.destPath, { encoding: 'utf8', mode: 0o600 });
    const writeChunk = (chunk: string): Promise<void> =>
      new Promise((resolve, reject) => {
        if (stream.write(chunk)) {
          resolve();
        } else {
          const onDrain = () => {
            stream.off('error', onError);
            resolve();
          };
          const onError = (err: Error) => {
            stream.off('drain', onDrain);
            reject(err);
          };
          stream.once('drain', onDrain);
          stream.once('error', onError);
        }
      });

    const closeStream = (): Promise<void> =>
      new Promise((resolve, reject) => {
        stream.once('finish', resolve);
        stream.once('error', reject);
        stream.end();
      });

    let rowCount = 0;
    try {
      if (options.format === 'csv') {
        await writeChunk(`${colNames.map((c) => escapeCsvCell(c, neutralizeFormulas)).join(',')}\n`);
        for (const rawRow of stmt.iterate() as Iterable<unknown[]>) {
          const line = rawRow
            .map((raw) => rawSqliteValueToCsv(raw, neutralizeFormulas))
            .join(',');
          await writeChunk(`${line}\n`);
          rowCount++;
        }
      } else {
        await writeChunk('[');
        for (const rawRow of stmt.iterate() as Iterable<unknown[]>) {
          const obj: Record<string, string | number | null> = Object.create(null);
          for (let i = 0; i < colNames.length; i++) {
            obj[colNames[i]] = rawSqliteValueToJson(rawRow[i]);
          }
          const prefix = rowCount === 0 ? '\n  ' : ',\n  ';
          await writeChunk(`${prefix}${JSON.stringify(obj)}`);
          rowCount++;
        }
        await writeChunk(rowCount > 0 ? '\n]\n' : ']\n');
      }

      await closeStream();
      return { tableName: table.name, destPath: options.destPath, rowCount };
    } catch (err) {
      stream.destroy();
      try {
        fs.unlinkSync(options.destPath);
      } catch {
        // Ignore cleanup error
      }
      throw mapSqliteError(err);
    }
  }

  close(): { closed: boolean } {
    if (this.db) {
      try {
        this.db.close();
      } catch {
        // Ignore close errors on shutdown
      }
      this.db = null;
      this.schemaCache = null;
    }
    return { closed: true };
  }
}

/**
 * Splits a multi-statement SQLite script on top-level semicolons in O(N) time while
 * respecting single-quoted strings, double-quoted identifiers, backticks, brackets,
 * comments, `BEGIN ... END` trigger blocks, and nested `CASE ... END` expressions.
 */
export function splitSqlStatements(sql: string): string[] {
  const statements: string[] = [];
  let stmtStart = 0;
  let i = 0;
  const len = sql.length;
  let inSingle = false;
  let inDouble = false;
  let inBacktick = false;
  let inBracket = false;
  let inLineComment = false;
  let inBlockComment = false;
  let triggerDepth = 0;
  let caseDepth = 0;

  const wordRegex = /[A-Za-z_]+/y;
  const isWordChar = (c: string): boolean =>
    (c >= 'A' && c <= 'Z') ||
    (c >= 'a' && c <= 'z') ||
    (c >= '0' && c <= '9') ||
    c === '_';

  while (i < len) {
    const ch = sql[i];
    const next = i + 1 < len ? sql[i + 1] : '';

    if (inLineComment) {
      if (ch === '\n') {
        inLineComment = false;
      }
      i++;
      continue;
    }

    if (inBlockComment) {
      if (ch === '*' && next === '/') {
        inBlockComment = false;
        i += 2;
        continue;
      }
      i++;
      continue;
    }

    if (inSingle) {
      if (ch === "'" && next === "'") {
        i += 2;
        continue;
      }
      if (ch === "'") {
        inSingle = false;
      }
      i++;
      continue;
    }

    if (inDouble) {
      if (ch === '"' && next === '"') {
        i += 2;
        continue;
      }
      if (ch === '"') {
        inDouble = false;
      }
      i++;
      continue;
    }

    if (inBacktick) {
      if (ch === '`' && next === '`') {
        i += 2;
        continue;
      }
      if (ch === '`') {
        inBacktick = false;
      }
      i++;
      continue;
    }

    if (inBracket) {
      if (ch === ']') {
        inBracket = false;
      }
      i++;
      continue;
    }

    // Comment starts
    if (ch === '-' && next === '-') {
      inLineComment = true;
      i += 2;
      continue;
    }
    if (ch === '/' && next === '*') {
      inBlockComment = true;
      i += 2;
      continue;
    }

    // Quote starts
    if (ch === "'") {
      inSingle = true;
      i++;
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      i++;
      continue;
    }
    if (ch === '`') {
      inBacktick = true;
      i++;
      continue;
    }
    if (ch === '[') {
      inBracket = true;
      i++;
      continue;
    }

    // Track BEGIN ... END inside CREATE TRIGGER statements and nested CASE ... END blocks
    if (((ch >= 'A' && ch <= 'Z') || (ch >= 'a' && ch <= 'z')) && (i === 0 || !isWordChar(sql[i - 1]))) {
      wordRegex.lastIndex = i;
      const wordMatch = wordRegex.exec(sql);
      if (wordMatch) {
        const word = wordMatch[0];
        const upper = word.toUpperCase();
        if (upper === 'BEGIN') {
          const prefix = sql.slice(stmtStart, i);
          if (/\bCREATE\s+(?:TEMP\s+|TEMPORARY\s+)?TRIGGER\b/i.test(prefix)) {
            triggerDepth++;
          }
        } else if (upper === 'CASE' && triggerDepth > 0) {
          caseDepth++;
        } else if (upper === 'END') {
          if (caseDepth > 0) {
            caseDepth--;
          } else if (triggerDepth > 0) {
            triggerDepth--;
          }
        }
        i += word.length;
        continue;
      }
    }

    if (ch === ';' && triggerDepth === 0) {
      const trimmed = sql.slice(stmtStart, i).trim();
      if (trimmed.length > 0 && !isCommentOnly(trimmed)) {
        statements.push(trimmed);
      }
      stmtStart = i + 1;
      i++;
      continue;
    }

    i++;
  }

  const tail = sql.slice(stmtStart).trim();
  if (tail.length > 0 && !isCommentOnly(tail)) {
    statements.push(tail);
  }
  return statements;
}

function rawSqliteValueToCsv(raw: unknown, neutralizeFormulas: boolean): string {
  if (raw === null || raw === undefined) {
    return '';
  }
  if (typeof raw === 'bigint') {
    return raw.toString();
  }
  if (typeof raw === 'number') {
    return String(raw);
  }
  if (Buffer.isBuffer(raw) || raw instanceof Uint8Array) {
    const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
    return `X'${buf.toString('hex').toUpperCase()}'`;
  }
  return escapeCsvCell(String(raw), neutralizeFormulas);
}

function rawSqliteValueToJson(raw: unknown): string | number | null {
  if (raw === null || raw === undefined) {
    return null;
  }
  if (typeof raw === 'bigint') {
    if (raw >= BigInt(Number.MIN_SAFE_INTEGER) && raw <= BigInt(Number.MAX_SAFE_INTEGER)) {
      return Number(raw);
    }
    return raw.toString();
  }
  if (typeof raw === 'number') {
    return raw;
  }
  if (Buffer.isBuffer(raw) || raw instanceof Uint8Array) {
    const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
    return `X'${buf.toString('hex').toUpperCase()}'`;
  }
  return String(raw);
}

function isCommentOnly(sql: string): boolean {
  const stripped = sql
    .replace(/--.*$/gm, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .trim();
  return stripped.length === 0;
}
