// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import {
  escapeLikePattern,
  formatStagedOperationsPreview,
  quoteIdent,
} from '../src/shared/sqlIdentifiers';
import {
  escapeCsvCell,
  neutralizeCsvFormula,
  sanitizeExportFilename,
} from '../src/shared/exportSafety';
import { validateWebviewRequest } from '../src/shared/ipcValidation';
import {
  buildFetchRowsQuery,
  buildStagedMutation,
  buildWhereFromRowId,
} from '../src/database/sqlBuilder';
import { splitSqlStatements } from '../src/database/dbEngine';
import type { StagedOperation, TableSchema } from '../src/shared/types';

const sampleTable: TableSchema = {
  name: 'order"items',
  type: 'table',
  sql: 'CREATE TABLE "order""items" (id INTEGER PRIMARY KEY, note TEXT, payload BLOB)',
  withoutRowId: false,
  isSystem: false,
  primaryKeyColumns: ['id'],
  foreignKeys: [],
  indexes: [],
  triggers: [],
  estimatedRowCount: null,
  columns: [
    {
      cid: 0,
      name: 'id',
      type: 'INTEGER',
      notNull: true,
      defaultValue: null,
      pkPosition: 1,
      isGenerated: false,
      isHidden: false,
      foreignKeys: [],
    },
    {
      cid: 1,
      name: 'note',
      type: 'TEXT',
      notNull: false,
      defaultValue: null,
      pkPosition: 0,
      isGenerated: false,
      isHidden: false,
      foreignKeys: [],
    },
    {
      cid: 2,
      name: 'payload',
      type: 'BLOB',
      notNull: false,
      defaultValue: null,
      pkPosition: 0,
      isGenerated: false,
      isHidden: false,
      foreignKeys: [],
    },
  ],
};

describe('sqlIdentifiers & sqlBuilder', () => {
  it('safely double-quotes identifiers containing quotes and injection attempts', () => {
    expect(quoteIdent('users')).toBe('"users"');
    expect(quoteIdent('order"items; DROP TABLE users;--')).toBe(
      '"order""items; DROP TABLE users;--"'
    );
    expect(() => quoteIdent('')).toThrow();
    expect(() => quoteIdent('bad\0name')).toThrow();
  });

  it('escapes LIKE wildcards cleanly', () => {
    expect(escapeLikePattern('100%_test\\path')).toBe('100\\%\\_test\\\\path');
  });

  it('builds parameterized fetchRows query with pagination, sort, and filter', () => {
    const built = buildFetchRowsQuery(sampleTable, {
      page: 2,
      pageSize: 50,
      sort: { column: 'note', direction: 'desc' },
      filter: { column: 'note', operator: 'contains', value: '50% off' },
    });

    expect(built.sql).toContain('FROM "order""items"');
    expect(built.sql).toContain('ORDER BY "note" DESC');
    expect(built.sql).toContain('LIMIT ? OFFSET ?');
    expect(built.params).toEqual(['%50\\% off%', 51, 100]);
  });

  it('combines multiple per-column filters with AND using parameterized bindings', () => {
    const built = buildFetchRowsQuery(sampleTable, {
      page: 0,
      pageSize: 25,
      filters: [
        { column: 'id', operator: 'gt', value: '10' },
        { column: 'note', operator: 'contains', value: 'vip' },
        { column: 'payload', operator: 'isNotNull', value: '' },
      ],
    });
    expect(built.sql).toContain(
      'WHERE "id" > ? AND CAST("note" AS TEXT) LIKE ? ESCAPE \'\\\' AND "payload" IS NOT NULL'
    );
    expect(built.params).toEqual([10, '%vip%', 26, 0]);
  });

  it('rejects unknown sort or filter columns to prevent SQL injection', () => {
    expect(() =>
      buildFetchRowsQuery(sampleTable, {
        page: 0,
        pageSize: 10,
        sort: { column: 'id; DROP TABLE users;--', direction: 'asc' },
      })
    ).toThrow(/Unknown sort column/);
  });

  it('builds parameterized INSERT, UPDATE, and DELETE statements', () => {
    const insertOp: StagedOperation = {
      id: '1',
      kind: 'insert',
      tableName: sampleTable.name,
      values: {
        note: { kind: 'text', value: "O'Reilly" },
        payload: { kind: 'blob', hex: 'DEADBEEF' },
      },
    };
    const ins = buildStagedMutation(sampleTable, insertOp);
    expect(ins.sql).toBe('INSERT INTO "order""items" ("note", "payload") VALUES (?, ?)');
    expect(ins.params[0]).toBe("O'Reilly");
    expect(Buffer.isBuffer(ins.params[1])).toBe(true);

    const updateOp: StagedOperation = {
      id: '2',
      kind: 'update',
      tableName: sampleTable.name,
      rowId: { kind: 'rowid', rowid: '42' },
      changes: { note: { kind: 'null' } },
    };
    const upd = buildStagedMutation(sampleTable, updateOp);
    expect(upd.sql).toBe('UPDATE "order""items" SET "note" = ? WHERE "_rowid_" = ?');
    expect(upd.params).toEqual([null, 42]);

    const delOp: StagedOperation = {
      id: '3',
      kind: 'delete',
      tableName: sampleTable.name,
      rowId: { kind: 'rowid', rowid: '42' },
    };
    const del = buildStagedMutation(sampleTable, delOp);
    expect(del.sql).toBe('DELETE FROM "order""items" WHERE "_rowid_" = ?');
    expect(del.params).toEqual([42]);

    const preview = formatStagedOperationsPreview([insertOp, updateOp, delOp]);
    expect(preview).toContain('BEGIN IMMEDIATE;');
    expect(preview).toContain("INSERT INTO \"order\"\"items\" (\"note\", \"payload\") VALUES ('O''Reilly', X'DEADBEEF');");
    expect(preview).toContain('COMMIT;');
  });

  it('supports composite PK addressing for WITHOUT ROWID tables', () => {
    const withoutRowIdTable: TableSchema = {
      ...sampleTable,
      withoutRowId: true,
      primaryKeyColumns: ['id', 'note'],
    };
    const where = buildWhereFromRowId(withoutRowIdTable, {
      kind: 'pk',
      values: {
        id: { kind: 'number', value: '7' },
        note: { kind: 'text', value: 'alpha' },
      },
    });
    expect(where.sql).toBe('"id" = ? AND "note" = ?');
    expect(where.params).toEqual([7, 'alpha']);
  });

  it('splits multi-statement SQL while preserving strings, comments, and triggers', () => {
    const script = `
      -- leading comment with ; semicolon
      CREATE TABLE t (id INTEGER PRIMARY KEY, msg TEXT);
      INSERT INTO t VALUES (1, 'hello; world');
      CREATE TRIGGER tr_t AFTER INSERT ON t
      BEGIN
        UPDATE t SET msg = 'updated; ok' WHERE id = NEW.id;
      END;
      SELECT * FROM t;
    `;
    const stmts = splitSqlStatements(script);
    expect(stmts).toHaveLength(4);
    expect(stmts[2]).toContain('CREATE TRIGGER tr_t');
    expect(stmts[2]).toContain('END');
    expect(stmts[3]).toBe('SELECT * FROM t');
  });

  it('preserves CASE ... END inside CREATE TRIGGER and splits large scripts in O(N)', () => {
    const script = `
      CREATE TRIGGER tr_case AFTER INSERT ON t
      BEGIN
        UPDATE t SET msg = CASE WHEN NEW.id > 0 THEN 'pos' ELSE 'neg' END WHERE id = NEW.id;
        INSERT INTO audit VALUES (NEW.id);
      END;
      SELECT 1;
    `;
    const stmts = splitSqlStatements(script);
    expect(stmts).toHaveLength(2);
    expect(stmts[0]).toContain('INSERT INTO audit VALUES (NEW.id);');
    expect(stmts[1]).toBe('SELECT 1');

    // Stress test O(N) performance on 10,000 statements
    const bigScript = Array.from({ length: 10_000 }, (_, i) => `SELECT ${i};`).join('\n');
    const start = performance.now();
    const bigStmts = splitSqlStatements(bigScript);
    expect(bigStmts).toHaveLength(10_000);
    expect(performance.now() - start).toBeLessThan(1000);
  });

  it('appends optimistic concurrency expectedValues predicates to UPDATE and DELETE mutations', () => {
    const upd = buildStagedMutation(sampleTable, {
      id: 'u-occ',
      kind: 'update',
      tableName: sampleTable.name,
      rowId: { kind: 'rowid', rowid: '10' },
      changes: { note: { kind: 'text', value: 'new' } },
      expectedValues: { note: { kind: 'text', value: 'old' }, payload: { kind: 'null' } },
    });
    expect(upd.sql).toBe(
      'UPDATE "order""items" SET "note" = ? WHERE "_rowid_" = ? AND "note" = ? AND "payload" IS NULL'
    );
    expect(upd.params).toEqual(['new', 10, 'old']);
  });

  it('sanitizes export filenames and neutralizes CSV formula injection safely', () => {
    expect(sanitizeExportFilename('../../etc/passwd')).toBe('etc_passwd');
    expect(sanitizeExportFilename('...hidden\x00file:name*?.txt')).toBe('hiddenfile_name_.txt');
    expect(sanitizeExportFilename('CON')).toBe('export');
    expect(sanitizeExportFilename('users_2026')).toBe('users_2026');

    expect(neutralizeCsvFormula('=SUM(A1:A10)')).toBe("'=SUM(A1:A10)");
    expect(neutralizeCsvFormula('@cmd')).toBe("'@cmd");
    expect(neutralizeCsvFormula('+1+1')).toBe("'+1+1");
    expect(neutralizeCsvFormula('-cmd|calc')).toBe("'-cmd|calc");
    expect(neutralizeCsvFormula('\t=1+1')).toBe("'\t=1+1");
    // Plain signed numbers remain unquoted numeric values
    expect(neutralizeCsvFormula('-42.5')).toBe('-42.5');
    expect(neutralizeCsvFormula('+3.14')).toBe('+3.14');
    // Respects opt-out flag
    expect(escapeCsvCell('=1+1', false)).toBe('=1+1');
  });

  it('runtime-validates and clamps Webview IPC requests', () => {
    const queryReq = validateWebviewRequest({
      type: 'executeQuery',
      sql: 'SELECT 1',
      maxRows: 999_999_999,
      offset: -50,
    });
    expect(queryReq).toEqual({
      type: 'executeQuery',
      sql: 'SELECT 1',
      maxRows: 50_000,
      offset: 0,
    });

    // Reject NUL bytes in passphrases
    expect(() =>
      validateWebviewRequest({
        type: 'unlock',
        config: { cipher: 'sqlcipher4', passphrase: 'abc\0def' },
        rememberInKeychain: false,
      })
    ).toThrow(/NUL/);

    // Reject excessive filter counts
    expect(() =>
      validateWebviewRequest({
        type: 'fetchRows',
        payload: {
          tableName: 't',
          page: 0,
          pageSize: 10,
          filters: Array.from({ length: 51 }, () => ({
            column: 'id',
            operator: 'equals',
            value: '1',
          })),
        },
      })
    ).toThrow(/at most 50/);

    // Reject unknown request types
    expect(() => validateWebviewRequest({ type: 'runShellCommand' })).toThrow(/Unsupported/);
  });
});
