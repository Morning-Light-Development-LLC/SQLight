// SPDX-License-Identifier: AGPL-3.0-or-later
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3-multiple-ciphers';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { isLikelyEncryptedFile } from '../src/database/cipherConfig';
import {
  MAX_INSPECT_CELL_BYTES,
  SqlightDatabaseEngine,
  SqlightEngineError,
} from '../src/database/dbEngine';

describe('SqlightDatabaseEngine integration tests', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sqlight-test-'));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  function createRelationalDb(dbPath: string): void {
    const db = new Database(dbPath);
    db.pragma('foreign_keys = ON');
    db.exec(`
      CREATE TABLE countries (
        code TEXT PRIMARY KEY,
        name TEXT NOT NULL
      ) WITHOUT ROWID;

      CREATE TABLE customers (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        full_name TEXT NOT NULL,
        country_code TEXT NOT NULL REFERENCES countries(code) ON DELETE RESTRICT,
        bio TEXT,
        avatar BLOB
      );

      CREATE TABLE orders (
        tenant_id INTEGER NOT NULL,
        order_no INTEGER NOT NULL,
        customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
        total REAL NOT NULL DEFAULT 0.0,
        PRIMARY KEY (tenant_id, order_no)
      ) WITHOUT ROWID;

      CREATE TABLE order_notes (
        id INTEGER PRIMARY KEY,
        tenant_id INTEGER NOT NULL,
        order_no INTEGER NOT NULL,
        body TEXT NOT NULL,
        FOREIGN KEY (tenant_id, order_no) REFERENCES orders(tenant_id, order_no)
      );

      CREATE VIEW customer_summary AS
      SELECT c.id, c.full_name, co.name AS country_name
      FROM customers c
      JOIN countries co ON co.code = c.country_code;

      CREATE INDEX idx_customers_country ON customers(country_code);

      INSERT INTO countries VALUES ('US', 'United States'), ('CA', 'Canada');
      INSERT INTO customers (full_name, country_code, bio, avatar) VALUES
        ('Ada Lovelace', 'US', 'Analytical Engine pioneer', X'89504E470D0A1A0A'),
        ('Alan Turing', 'CA', NULL, NULL);
      INSERT INTO orders VALUES (10, 1001, 1, 199.95);
      INSERT INTO order_notes VALUES (1, 10, 1001, 'Priority shipment');
    `);
    db.close();
  }

  it('inspects tables, views, columns, data types, PKs, FKs, WITHOUT ROWID, and relationships', () => {
    const dbPath = path.join(tmpDir, 'relational.sqlite');
    createRelationalDb(dbPath);

    const engine = new SqlightDatabaseEngine();
    const schema = engine.open({
      filePath: dbPath,
      cacheSizeMB: 32,
      foreignKeysEnabled: true,
    });

    expect(schema.isEncrypted).toBe(false);
    expect(schema.tables.map((t) => t.name)).toContain('customers');
    expect(schema.views.map((v) => v.name)).toEqual(['customer_summary']);

    const countries = schema.tables.find((t) => t.name === 'countries')!;
    expect(countries.withoutRowId).toBe(true);
    expect(countries.primaryKeyColumns).toEqual(['code']);

    const orders = schema.tables.find((t) => t.name === 'orders')!;
    expect(orders.withoutRowId).toBe(true);
    expect(orders.primaryKeyColumns).toEqual(['tenant_id', 'order_no']);

    // Verify single & composite foreign key relationships
    const customerToCountry = schema.relationships.find(
      (r) => r.fromTable === 'customers' && r.toTable === 'countries'
    );
    expect(customerToCountry).toBeDefined();
    expect(customerToCountry?.fromColumns).toEqual(['country_code']);
    expect(customerToCountry?.toColumns).toEqual(['code']);

    const compositeNoteFk = schema.relationships.find(
      (r) => r.fromTable === 'order_notes' && r.toTable === 'orders'
    );
    expect(compositeNoteFk).toBeDefined();
    expect(compositeNoteFk?.fromColumns).toEqual(['tenant_id', 'order_no']);
    expect(compositeNoteFk?.toColumns).toEqual(['tenant_id', 'order_no']);

    engine.close();
  });

  it('performs CRUD transactions across rowid and WITHOUT ROWID tables and rolls back on FK failure', () => {
    const dbPath = path.join(tmpDir, 'crud.sqlite');
    createRelationalDb(dbPath);

    const engine = new SqlightDatabaseEngine();
    engine.open({ filePath: dbPath, cacheSizeMB: 32, foreignKeysEnabled: true });

    // Insert + Update + Delete inside one atomic transaction
    const applyRes = engine.applyChanges([
      {
        id: 'ins-1',
        kind: 'insert',
        tableName: 'countries',
        values: {
          code: { kind: 'text', value: 'UK' },
          name: { kind: 'text', value: 'United Kingdom' },
        },
      },
      {
        id: 'upd-1',
        kind: 'update',
        tableName: 'countries',
        rowId: { kind: 'pk', values: { code: { kind: 'text', value: 'CA' } } },
        changes: { name: { kind: 'text', value: 'Canada (Updated)' } },
      },
      {
        id: 'upd-2',
        kind: 'update',
        tableName: 'customers',
        rowId: { kind: 'rowid', rowid: '1' },
        changes: { full_name: { kind: 'text', value: 'Augusta Ada King' } },
      },
    ]);

    expect(applyRes.applied).toBe(3);

    const countriesRows = engine.fetchRows({ tableName: 'countries', page: 0, pageSize: 20 });
    expect(countriesRows.rows).toHaveLength(3);

    // Violate FK constraint in second operation — ensure first insert rolls back atomically
    expect(() =>
      engine.applyChanges([
        {
          id: 'ins-rollback',
          kind: 'insert',
          tableName: 'countries',
          values: {
            code: { kind: 'text', value: 'ZZ' },
            name: { kind: 'text', value: 'Should Rollback' },
          },
        },
        {
          id: 'bad-fk',
          kind: 'insert',
          tableName: 'customers',
          values: {
            full_name: { kind: 'text', value: 'Invalid User' },
            country_code: { kind: 'text', value: 'NON_EXISTENT' },
          },
        },
      ])
    ).toThrow(SqlightEngineError);

    const afterRollback = engine.fetchRows({ tableName: 'countries', page: 0, pageSize: 20 });
    expect(afterRollback.rows).toHaveLength(3);

    engine.close();
  });

  it('resolves single-column and composite foreign key lookups accurately', () => {
    const dbPath = path.join(tmpDir, 'fk.sqlite');
    createRelationalDb(dbPath);

    const engine = new SqlightDatabaseEngine();
    engine.open({ filePath: dbPath, cacheSizeMB: 32, foreignKeysEnabled: true });

    // Single FK: customers.country_code -> countries.code
    const countryLookup = engine.lookupForeignKey({
      toTable: 'countries',
      criteria: { code: { kind: 'text', value: 'US' } },
    });
    expect(countryLookup.rows).toHaveLength(1);
    expect(countryLookup.rows[0].cells[1]).toEqual({ kind: 'text', value: 'United States' });

    // Composite FK: order_notes(tenant_id, order_no) -> orders(tenant_id, order_no)
    const orderLookup = engine.lookupForeignKey({
      toTable: 'orders',
      criteria: {
        tenant_id: { kind: 'number', value: '10' },
        order_no: { kind: 'number', value: '1001' },
      },
    });
    expect(orderLookup.rows).toHaveLength(1);
    expect(orderLookup.rows[0].cells[3]).toEqual({ kind: 'real', value: 199.95 });

    engine.close();
  });

  it('analyzes multi-level foreign key delete impact and deletes associated records atomically with FK checks ON', () => {
    const dbPath = path.join(tmpDir, 'cascade-impact.sqlite');
    {
      const db = new Database(dbPath);
      db.pragma('foreign_keys = ON');
      db.exec(`
        CREATE TABLE artists (id TEXT PRIMARY KEY, name TEXT NOT NULL);
        CREATE TABLE albums (
          id TEXT PRIMARY KEY,
          artist_id TEXT NOT NULL REFERENCES artists(id) ON DELETE NO ACTION,
          title TEXT NOT NULL
        );
        CREATE TABLE tracks (
          id TEXT PRIMARY KEY,
          album_id TEXT NOT NULL REFERENCES albums(id) ON DELETE NO ACTION,
          artist_id TEXT NOT NULL REFERENCES artists(id) ON DELETE NO ACTION,
          title TEXT NOT NULL
        );
        CREATE TABLE playlist_items (
          id INTEGER PRIMARY KEY,
          track_id TEXT NOT NULL REFERENCES tracks(id) ON DELETE NO ACTION
        );
        CREATE TABLE album_artists (
          album_id TEXT NOT NULL REFERENCES albums(id) ON DELETE CASCADE,
          artist_id TEXT NOT NULL REFERENCES artists(id) ON DELETE CASCADE,
          PRIMARY KEY (album_id, artist_id)
        );
        CREATE TABLE audit_notes (
          id INTEGER PRIMARY KEY,
          artist_id TEXT REFERENCES artists(id) ON DELETE SET NULL,
          note TEXT
        );

        INSERT INTO artists VALUES ('a1', 'Target Artist'), ('a2', 'Keep Artist');
        INSERT INTO albums VALUES ('alb1', 'a1', 'Album 1'), ('alb2', 'a2', 'Album 2');
        INSERT INTO tracks VALUES ('t1', 'alb1', 'a1', 'Track 1'), ('t2', 'alb1', 'a1', 'Track 2'), ('t3', 'alb2', 'a2', 'Other');
        INSERT INTO playlist_items VALUES (1, 't1');
        INSERT INTO album_artists VALUES ('alb1', 'a1'), ('alb2', 'a2');
        INSERT INTO audit_notes VALUES (1, 'a1', 'Keep note with SET NULL');
      `);
      db.close();
    }

    const engine = new SqlightDatabaseEngine();
    engine.open({ filePath: dbPath, cacheSizeMB: 16, foreignKeysEnabled: true });

    const artistRows = engine.fetchRows({ tableName: 'artists', page: 0, pageSize: 10 });
    const targetRowId = artistRows.rows[0].rowId!;

    // Direct delete alone must still be blocked by FK constraint
    expect(() =>
      engine.applyChanges([
        { id: 'direct-1', kind: 'delete', tableName: 'artists', rowId: targetRowId },
      ])
    ).toThrow(SqlightEngineError);

    // Analyze impact across direct + transitive tables
    const impact = engine.analyzeDeleteImpact('artists', [targetRowId]);
    expect(impact.hasBlockingReferences).toBe(true);
    expect(impact.truncated).toBe(false);
    expect(impact.groups.find((g) => g.tableName === 'albums')?.rowCount).toBe(1);
    expect(impact.groups.find((g) => g.tableName === 'tracks')?.rowCount).toBe(2);
    expect(impact.groups.find((g) => g.tableName === 'playlist_items')?.rowCount).toBe(1);
    expect(impact.groups.find((g) => g.tableName === 'audit_notes')?.onDeleteAction).toBe('SET NULL');

    // Audit note with ON DELETE SET NULL must NOT be scheduled for deletion
    expect(impact.cascadeOperations.some((op) => op.tableName === 'audit_notes')).toBe(false);
    // Target artist must be deleted last
    expect(impact.cascadeOperations[impact.cascadeOperations.length - 1].tableName).toBe('artists');

    // Execute leaf-first cascade delete atomically with PRAGMA foreign_keys = ON
    const applied = engine.applyChanges(impact.cascadeOperations);
    expect(applied.applied).toBe(5); // 1 playlist_item + 2 tracks + 1 album + 1 artist (album_artists auto-cascaded by SQLite)

    // Verify target + associated records deleted, unrelated artist untouched, SET NULL row preserved
    expect(engine.getTableCount('artists').count).toBe(1);
    expect(engine.getTableCount('albums').count).toBe(1);
    expect(engine.getTableCount('tracks').count).toBe(1);
    expect(engine.getTableCount('playlist_items').count).toBe(0);
    expect(engine.getTableCount('album_artists').count).toBe(1);
    const auditRow = engine.fetchRows({ tableName: 'audit_notes', page: 0, pageSize: 10 }).rows[0];
    expect(auditRow.cells[1]).toEqual({ kind: 'null' });

    engine.close();
  });

  it('detects, unlocks, and queries SQLCipher v4 and ChaCha20 encrypted databases', () => {
    // 1. SQLCipher v4 encrypted database
    const sqlcipherPath = path.join(tmpDir, 'secret-sqlcipher.db');
    {
      const db = new Database(sqlcipherPath);
      db.pragma("cipher = 'sqlcipher'");
      db.pragma('legacy = 4');
      db.pragma("key = 'correct-horse-battery-staple'");
      db.exec('CREATE TABLE secrets (id INTEGER PRIMARY KEY, label TEXT);');
      db.exec("INSERT INTO secrets (label) VALUES ('top-secret-v4');");
      db.close();
    }

    expect(isLikelyEncryptedFile(sqlcipherPath)).toBe(true);

    const engine = new SqlightDatabaseEngine();

    // Opening without credentials must signal ENCRYPTED_DB_REQUIRED
    try {
      engine.open({ filePath: sqlcipherPath, cacheSizeMB: 16, foreignKeysEnabled: true });
      expect.unreachable('Should have required encryption credentials');
    } catch (err) {
      expect(err).toBeInstanceOf(SqlightEngineError);
      expect((err as SqlightEngineError).code).toBe('ENCRYPTED_DB_REQUIRED');
    }

    // Opening with wrong passphrase must signal INVALID_PASSPHRASE
    try {
      engine.open({
        filePath: sqlcipherPath,
        cacheSizeMB: 16,
        foreignKeysEnabled: true,
        encryption: { cipher: 'sqlcipher4', passphrase: 'wrong-password' },
      });
      expect.unreachable('Should have rejected wrong passphrase');
    } catch (err) {
      expect(err).toBeInstanceOf(SqlightEngineError);
      expect((err as SqlightEngineError).code).toBe('INVALID_PASSPHRASE');
    }

    // Unlocking with correct SQLCipher v4 credentials succeeds
    const schema = engine.open({
      filePath: sqlcipherPath,
      cacheSizeMB: 16,
      foreignKeysEnabled: true,
      encryption: { cipher: 'sqlcipher4', passphrase: 'correct-horse-battery-staple' },
    });
    expect(schema.isEncrypted).toBe(true);
    expect(schema.cipherUsed).toBe('sqlcipher4');
    expect(schema.tables.map((t) => t.name)).toContain('secrets');

    const rows = engine.fetchRows({ tableName: 'secrets', page: 0, pageSize: 10 });
    expect(rows.rows[0].cells[1]).toEqual({ kind: 'text', value: 'top-secret-v4' });

    // Verify temp_store = MEMORY (2) and secure_delete = ON (1) on encrypted connections
    const tempStoreRes = engine.executeQuery('PRAGMA temp_store;');
    expect(tempStoreRes.rows[0][0]).toEqual({ kind: 'integer', value: '2' });
    const secureDelRes = engine.executeQuery('PRAGMA secure_delete;');
    expect(secureDelRes.rows[0][0]).toEqual({ kind: 'integer', value: '1' });

    // Reject NUL byte in passphrase without leaking passphrase prefix in error text
    try {
      engine.open({
        filePath: sqlcipherPath,
        cacheSizeMB: 16,
        foreignKeysEnabled: true,
        encryption: { cipher: 'sqlcipher4', passphrase: 'TOPSECRET_PREFIX\0suffix' },
      });
      expect.unreachable('Should have rejected NUL byte in passphrase');
    } catch (err) {
      expect(err).toBeInstanceOf(SqlightEngineError);
      expect((err as SqlightEngineError).message).not.toContain('TOPSECRET_PREFIX');
    }
    engine.close();

    // Verify raw hex key via binary db.key(Buffer)
    const rawHexPath = path.join(tmpDir, 'secret-rawhex.db');
    const rawHex = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
    {
      const db = new Database(rawHexPath);
      db.pragma("cipher = 'sqlcipher'");
      db.pragma('legacy = 4');
      db.key(Buffer.from(`x'${rawHex}'`, 'ascii'));
      db.exec("CREATE TABLE raw_t (v TEXT); INSERT INTO raw_t VALUES ('hex-ok');");
      db.close();
    }
    const rawSchema = engine.open({
      filePath: rawHexPath,
      cacheSizeMB: 16,
      foreignKeysEnabled: true,
      encryption: { cipher: 'sqlcipher4', passphrase: rawHex, isRawHexKey: true },
    });
    expect(rawSchema.tables.map((t) => t.name)).toContain('raw_t');
    engine.close();

    // 2. ChaCha20-Poly1305 encrypted database
    const chachaPath = path.join(tmpDir, 'secret-chacha.db');
    {
      const db = new Database(chachaPath);
      db.pragma("cipher = 'chacha20'");
      db.pragma("key = 'chacha-key-123'");
      db.exec('CREATE TABLE vault (id INTEGER PRIMARY KEY, token TEXT);');
      db.exec("INSERT INTO vault (token) VALUES ('chacha-verified');");
      db.close();
    }

    expect(isLikelyEncryptedFile(chachaPath)).toBe(true);
    const chachaSchema = engine.open({
      filePath: chachaPath,
      cacheSizeMB: 16,
      foreignKeysEnabled: true,
      encryption: { cipher: 'chacha20', passphrase: 'chacha-key-123' },
    });
    expect(chachaSchema.tables.map((t) => t.name)).toContain('vault');
    engine.close();
  });

  it('handles large row counts and multi-megabyte BLOB/TEXT cells with fast pagination and on-demand inspection', async () => {
    const dbPath = path.join(tmpDir, 'large.sqlite');
    const bigText = 'A'.repeat(120_000);
    const bigBlob = Buffer.alloc(2 * 1024 * 1024, 0xab); // 2 MB blob

    {
      const db = new Database(dbPath);
      db.exec('CREATE TABLE events (id INTEGER PRIMARY KEY, label TEXT, details TEXT, data BLOB);');
      const insert = db.prepare('INSERT INTO events (label, details, data) VALUES (?, ?, ?)');
      const seed = db.transaction(() => {
        insert.run('big-row', bigText, bigBlob);
        for (let i = 2; i <= 50_000; i++) {
          insert.run(`event-${i}`, `short-detail-${i}`, null);
        }
      });
      seed();
      db.close();
    }

    const engine = new SqlightDatabaseEngine();
    engine.open({ filePath: dbPath, cacheSizeMB: 32, foreignKeysEnabled: true });

    const pageRes = engine.fetchRows({ tableName: 'events', page: 0, pageSize: 100 });
    expect(pageRes.rows).toHaveLength(100);
    expect(pageRes.hasMore).toBe(true);
    expect(pageRes.durationMs).toBeLessThan(200);

    // Verify SQL-level truncation kept preview small
    const detailsCell = pageRes.rows[0].cells[2];
    expect(detailsCell.kind).toBe('text');
    if (detailsCell.kind === 'text') {
      expect(detailsCell.truncated).toBe(true);
      expect(detailsCell.value.length).toBe(512);
      expect(detailsCell.byteLength).toBe(120_000);
    }

    const blobCell = pageRes.rows[0].cells[3];
    expect(blobCell.kind).toBe('blob');
    if (blobCell.kind === 'blob') {
      expect(blobCell.byteLength).toBe(2 * 1024 * 1024);
      expect(blobCell.previewHex.length).toBe(128); // 64 bytes hex
    }

    // Fetch full cell on demand (120 KB text is below 1 MB cap)
    const fullText = engine.getCellValue('events', 'details', pageRes.rows[0].rowId!);
    expect(fullText.kind).toBe('text');
    if (fullText.kind === 'text') {
      expect(fullText.value.length).toBe(120_000);
      expect(fullText.truncated).toBe(false);
    }

    // 2 MB BLOB is safely capped at 1 MB for inline inspection
    const cappedBlob = engine.getCellValue('events', 'data', pageRes.rows[0].rowId!);
    expect(cappedBlob.kind).toBe('blob');
    if (cappedBlob.kind === 'blob') {
      expect(cappedBlob.truncated).toBe(true);
      expect(cappedBlob.byteLength).toBe(2 * 1024 * 1024);
      expect(cappedBlob.previewHex.length).toBe(MAX_INSPECT_CELL_BYTES * 2);
    }

    // Streaming chunked cell export writes the complete 2 MB binary BLOB with 0o600 permissions
    const cellExportPath = path.join(tmpDir, 'exported-blob.bin');
    const cellExportRes = await engine.exportCellValue({
      tableName: 'events',
      columnName: 'data',
      rowId: pageRes.rows[0].rowId!,
      destPath: cellExportPath,
    });
    expect(cellExportRes.byteLength).toBe(2 * 1024 * 1024);
    expect(fs.readFileSync(cellExportPath).equals(bigBlob)).toBe(true);
    if (process.platform !== 'win32') {
      expect(fs.statSync(cellExportPath).mode & 0o777).toBe(0o600);
    }

    // Verify exact count and streaming backup
    expect(engine.getTableCount('events').count).toBe(50_000);
    const backupPath = path.join(tmpDir, 'large-backup.sqlite');
    await engine.backupTo(backupPath);
    expect(fs.existsSync(backupPath)).toBe(true);

    // Verify EXPLAIN QUERY PLAN and query row capping
    const explain = engine.explainQuery('SELECT * FROM events WHERE id = 100');
    expect(explain.columns.length).toBeGreaterThan(0);

    const capped = engine.executeQuery('SELECT id, label FROM events', 25, 0);
    expect(capped.rows).toHaveLength(25);
    expect(capped.hasMore).toBe(true);

    // Verify streaming full-table export writes ALL 50,000 rows (not just page size) without truncating text
    const csvPath = path.join(tmpDir, 'events-full.csv');
    const csvRes = await engine.exportTable({
      tableName: 'events',
      destPath: csvPath,
      format: 'csv',
      sort: { column: 'id', direction: 'asc' },
    });
    expect(csvRes.rowCount).toBe(50_000);
    const csvContent = fs.readFileSync(csvPath, 'utf8');
    const csvLines = csvContent.trimEnd().split('\n');
    expect(csvLines).toHaveLength(50_001); // header + 50,000 rows
    expect(csvLines[0]).toBe('id,label,details,data');
    expect(csvLines[1]).toContain(bigText); // full untruncated 120 KB text

    const jsonPath = path.join(tmpDir, 'events-full.json');
    const jsonRes = await engine.exportTable({
      tableName: 'events',
      destPath: jsonPath,
      format: 'json',
    });
    expect(jsonRes.rowCount).toBe(50_000);
    const parsedJson = JSON.parse(fs.readFileSync(jsonPath, 'utf8')) as Array<Record<string, unknown>>;
    expect(parsedJson).toHaveLength(50_000);
    expect(parsedJson[0].details).toBe(bigText);

    engine.close();
  });

  it('enforces defensive SQLite pragmas, Read-Only mode, explainQuery guard, CSV safety, and optimistic concurrency', async () => {
    const dbPath = path.join(tmpDir, 'hardened.sqlite');
    {
      const db = new Database(dbPath);
      db.exec(`
        CREATE TABLE items (
          id INTEGER PRIMARY KEY,
          "__proto__" TEXT,
          "constructor" TEXT,
          formula TEXT
        );
        INSERT INTO items VALUES (1, 'proto-val', 'ctor-val', '=SUM(A1:A5)');
        INSERT INTO items VALUES (2, 'safe', 'ok', '-42.5');
      `);
      db.close();
    }

    const engine = new SqlightDatabaseEngine();

    // Reject file: URI filenames
    expect(() =>
      engine.open({ filePath: `file:${dbPath}`, cacheSizeMB: 16, foreignKeysEnabled: true })
    ).toThrow(SqlightEngineError);

    // Open in Read-Only mode and verify defensive pragmas
    const roSchema = engine.open({
      filePath: dbPath,
      cacheSizeMB: 16,
      foreignKeysEnabled: true,
      readonly: true,
    });
    expect(roSchema.readonly).toBe(true);
    expect(engine.executeQuery('PRAGMA trusted_schema;').rows[0][0]).toEqual({
      kind: 'integer',
      value: '0',
    });
    expect(engine.executeQuery('PRAGMA cell_size_check;').rows[0][0]).toEqual({
      kind: 'integer',
      value: '1',
    });

    // Read-Only mode blocks writes, ATTACH, and applyChanges
    expect(() => engine.executeQuery("INSERT INTO items VALUES (3, 'x', 'y', 'z')")).toThrow(
      /Read-Only/i
    );
    expect(() => engine.executeQuery(`ATTACH DATABASE '${path.join(tmpDir, 'other.db')}' AS ext`)).toThrow(
      /Read-Only/i
    );
    expect(() =>
      engine.applyChanges([
        { id: 'del-ro', kind: 'delete', tableName: 'items', rowId: { kind: 'rowid', rowid: '1' } },
      ])
    ).toThrow(/Read-Only/i);

    // explainQuery rejects multi-statement inputs
    expect(() => engine.explainQuery('SELECT 1; SELECT 2;')).toThrow(/exactly one/i);

    // Prototype-safe JSON export preserves __proto__ and constructor columns
    const jsonPath = path.join(tmpDir, 'proto.json');
    await engine.exportTable({ tableName: 'items', destPath: jsonPath, format: 'json' });
    const rawJsonText = fs.readFileSync(jsonPath, 'utf8');
    expect(rawJsonText).toContain('"__proto__":"proto-val"');
    expect(rawJsonText).toContain('"constructor":"ctor-val"');
    if (process.platform !== 'win32') {
      expect(fs.statSync(jsonPath).mode & 0o777).toBe(0o600);
    }

    // CSV export neutralizes formula triggers while preserving negative numbers
    const csvPath = path.join(tmpDir, 'safe.csv');
    await engine.exportTable({ tableName: 'items', destPath: csvPath, format: 'csv' });
    const csvText = fs.readFileSync(csvPath, 'utf8');
    expect(csvText).toContain("'=SUM(A1:A5)");
    expect(csvText).toContain(',-42.5\n');

    engine.close();

    // Optimistic concurrency (TOCTOU): external modification before commit rolls back atomically
    engine.open({ filePath: dbPath, cacheSizeMB: 16, foreignKeysEnabled: true, readonly: false });
    const extDb = new Database(dbPath);
    extDb.exec("UPDATE items SET formula = 'modified-externally' WHERE id = 1;");
    extDb.close();

    try {
      engine.applyChanges([
        {
          id: 'u-1',
          kind: 'update',
          tableName: 'items',
          rowId: { kind: 'rowid', rowid: '2' },
          changes: { formula: { kind: 'text', value: 'should-rollback' } },
          expectedValues: { formula: { kind: 'text', value: '-42.5' } },
        },
        {
          id: 'u-stale',
          kind: 'update',
          tableName: 'items',
          rowId: { kind: 'rowid', rowid: '1' },
          changes: { formula: { kind: 'text', value: 'overwrite' } },
          expectedValues: { formula: { kind: 'text', value: '=SUM(A1:A5)' } },
        },
      ]);
      expect.unreachable('Should have failed with CONFLICT');
    } catch (err) {
      expect(err).toBeInstanceOf(SqlightEngineError);
      expect((err as SqlightEngineError).code).toBe('CONFLICT');
    }

    // Verify first update rolled back cleanly
    const row2 = engine.fetchRows({ tableName: 'items', page: 0, pageSize: 10 }).rows[1];
    expect(row2.cells[3]).toEqual({ kind: 'text', value: '-42.5' });

    engine.close();
  });
});
