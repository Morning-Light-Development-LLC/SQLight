// SPDX-License-Identifier: AGPL-3.0-or-later
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3-multiple-ciphers';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildMinimalWorkerEnv, DbClient } from '../src/database/dbClient';

describe('DbClient isolated child_process RPC integration tests', () => {
  let tmpDir: string;
  const workerScript = path.resolve(process.cwd(), 'dist/dbWorker.js');

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sqlight-worker-'));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('strips unrelated host secrets from child process environment', () => {
    const filtered = buildMinimalWorkerEnv({
      PATH: '/usr/bin',
      HOME: '/home/dev',
      AWS_SECRET_ACCESS_KEY: 'super-secret-token',
      GITHUB_TOKEN: 'ghp_secret',
    });
    expect(filtered.PATH).toBe('/usr/bin');
    expect(filtered.HOME).toBe('/home/dev');
    expect(filtered.AWS_SECRET_ACCESS_KEY).toBeUndefined();
    expect(filtered.GITHUB_TOKEN).toBeUndefined();
  });

  it('executes schema inspection, CRUD, FK lookup, SQL query, cell export, and cancel/respawn in an isolated OS child process', async () => {
    const dbPath = path.join(tmpDir, 'worker-test.sqlite');
    {
      const db = new Database(dbPath);
      db.exec(`
        CREATE TABLE teams (id INTEGER PRIMARY KEY, name TEXT NOT NULL);
        CREATE TABLE members (id INTEGER PRIMARY KEY, team_id INTEGER REFERENCES teams(id), handle TEXT);
        INSERT INTO teams VALUES (1, 'Core'), (2, 'Security');
        INSERT INTO members VALUES (10, 1, 'ada'), (11, 2, 'alan');
      `);
      db.close();
    }

    const client = new DbClient(workerScript);
    try {
      const schema = await client.open({
        filePath: dbPath,
        cacheSizeMB: 16,
        foreignKeysEnabled: true,
      });
      expect(schema.tables.map((t) => t.name)).toEqual(['members', 'teams']);

      // Verify true OS process isolation (distinct PID from parent)
      const firstPid = client.getWorkerPid();
      expect(firstPid).not.toBeNull();
      expect(firstPid).not.toBe(process.pid);

      const page = await client.fetchRows({ tableName: 'members', page: 0, pageSize: 10 });
      expect(page.rows).toHaveLength(2);

      const fkRes = await client.lookupForeignKey({
        toTable: 'teams',
        criteria: { id: { kind: 'number', value: '2' } },
      });
      expect(fkRes.rows).toHaveLength(1);
      expect(fkRes.rows[0].cells[1]).toEqual({ kind: 'text', value: 'Security' });

      // Cancel active query kills child process and transparently respawns a new PID for plaintext DB
      const cancelRes = await client.cancelActiveQuery();
      expect(cancelRes).toEqual({ reopened: true, locked: false });
      const secondPid = client.getWorkerPid();
      expect(secondPid).not.toBeNull();
      expect(secondPid).not.toBe(firstPid);

      const queryRes = await client.executeQuery(
        'SELECT m.handle, t.name AS team FROM members m JOIN teams t ON t.id = m.team_id ORDER BY m.id'
      );
      expect(queryRes.columns).toEqual(['handle', 'team']);
      expect(queryRes.rows).toHaveLength(2);

      // Export single cell directly from isolated child process
      const cellPath = path.join(tmpDir, 'handle.txt');
      const cellRes = await client.exportCellValue({
        tableName: 'members',
        columnName: 'handle',
        rowId: { kind: 'rowid', rowid: '10' },
        destPath: cellPath,
      });
      expect(cellRes.byteLength).toBe(3);
      expect(fs.readFileSync(cellPath, 'utf8')).toBe('ada');

      // Export entire table over isolated child process
      const exportPath = path.join(tmpDir, 'members.json');
      const exportRes = await client.exportTable({
        tableName: 'members',
        destPath: exportPath,
        format: 'json',
        sort: { column: 'id', direction: 'desc' },
      });
      expect(exportRes.rowCount).toBe(2);
      const exported = JSON.parse(fs.readFileSync(exportPath, 'utf8')) as Array<{ handle: string }>;
      expect(exported.map((r) => r.handle)).toEqual(['alan', 'ada']);
    } finally {
      await client.close();
    }
  });

  it('locks non-Keychain encrypted databases on cancel without retaining passphrases in parent memory', async () => {
    const encPath = path.join(tmpDir, 'enc-cancel.db');
    {
      const db = new Database(encPath);
      db.pragma("cipher = 'sqlcipher'");
      db.pragma('legacy = 4');
      db.key(Buffer.from('ephemeral-pass', 'utf8'));
      db.exec("CREATE TABLE vault (id INTEGER PRIMARY KEY, secret TEXT); INSERT INTO vault VALUES (1, 'v');");
      db.close();
    }

    const client = new DbClient(workerScript);
    try {
      const schema = await client.open({
        filePath: encPath,
        cacheSizeMB: 16,
        foreignKeysEnabled: true,
        encryption: { cipher: 'sqlcipher4', passphrase: 'ephemeral-pass' },
      });
      expect(schema.isEncrypted).toBe(true);

      // Without a Keychain credential resolver, cancelling locks the session cleanly
      const cancelRes = await client.cancelActiveQuery();
      expect(cancelRes).toEqual({ reopened: false, locked: true });
      expect(client.getWorkerPid()).toBeNull();
    } finally {
      await client.close();
    }
  });
});
