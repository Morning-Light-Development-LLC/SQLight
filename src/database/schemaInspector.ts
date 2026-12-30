// SPDX-License-Identifier: AGPL-3.0-or-later
import fs from 'node:fs';
import path from 'node:path';
import type Database from 'better-sqlite3-multiple-ciphers';
import { quoteIdent } from '../shared/sqlIdentifiers';
import type {
  CipherProfile,
  ColumnSchema,
  DatabaseSchema,
  ForeignKeyRef,
  IndexSchema,
  RelationshipEdge,
  TableSchema,
  TriggerSchema,
} from '../shared/types';

interface SqliteMasterRow {
  type: string;
  name: string;
  tbl_name: string;
  sql: string | null;
}

interface TableXInfoRow {
  cid: number;
  name: string;
  type: string;
  notnull: number;
  dflt_value: string | null;
  pk: number;
  hidden: number;
}

interface ForeignKeyListRow {
  id: number;
  seq: number;
  table: string;
  from: string;
  to: string | null;
  on_update: string;
  on_delete: string;
}

interface IndexListRow {
  seq: number;
  name: string;
  unique: number;
  origin: string;
  partial: number;
}

interface IndexInfoRow {
  seqno: number;
  cid: number;
  name: string | null;
}

/**
 * Reads sqlite_stat1 approximate row counts if ANALYZE has been run on the database.
 * Instantaneous even on multi-gigabyte databases.
 */
function readApproximateRowCounts(db: Database.Database): Map<string, number> {
  const counts = new Map<string, number>();
  try {
    const hasStat1 = db
      .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'sqlite_stat1'")
      .get();
    if (!hasStat1) {
      return counts;
    }
    const rows = db.prepare('SELECT tbl, stat FROM sqlite_stat1').all() as Array<{
      tbl: string;
      stat: string | null;
    }>;
    for (const row of rows) {
      if (!row.stat || counts.has(row.tbl)) {
        continue;
      }
      const firstNum = Number.parseInt(row.stat.split(' ')[0] ?? '', 10);
      if (Number.isFinite(firstNum) && firstNum >= 0) {
        counts.set(row.tbl, firstNum);
      }
    }
  } catch {
    // Non-fatal: approximate counts are optional hints.
  }
  return counts;
}

/**
 * Checks whether a SQLite table is WITHOUT ROWID.
 * Skips probing virtual tables so opening an untrusted DB never invokes virtual table callbacks.
 */
function detectWithoutRowId(db: Database.Database, tableName: string, createSql: string): boolean {
  if (/\bWITHOUT\s+ROWID\b/i.test(createSql) || /\bCREATE\s+VIRTUAL\s+TABLE\b/i.test(createSql)) {
    return true;
  }
  try {
    db.prepare(`SELECT "_rowid_" FROM ${quoteIdent(tableName)} LIMIT 0`).all();
    return false;
  } catch {
    return true;
  }
}

/**
 * Inspects the full schema of an open SQLite database (tables, views, columns, data types,
 * primary keys, foreign keys, indexes, triggers, and normalized relationship edges).
 */
export function inspectDatabaseSchema(
  db: Database.Database,
  options: {
    filePath: string;
    isEncrypted: boolean;
    cipherUsed: CipherProfile | null;
    readonly?: boolean;
  }
): DatabaseSchema {
  const masterRows = db
    .prepare(
      `SELECT type, name, tbl_name, sql
       FROM sqlite_master
       WHERE type IN ('table', 'view', 'index', 'trigger')
       ORDER BY name COLLATE NOCASE ASC`
    )
    .all() as SqliteMasterRow[];

  const versionRow = db.prepare('SELECT sqlite_version() AS version').get() as { version: string };
  const fkEnabledVal = db.pragma('foreign_keys', { simple: true });
  const foreignKeysEnabled = Number(fkEnabledVal) === 1;

  const indexSqlByName = new Map<string, string | null>();
  const triggersByTable = new Map<string, TriggerSchema[]>();

  for (const row of masterRows) {
    if (row.type === 'index') {
      indexSqlByName.set(row.name, row.sql);
    } else if (row.type === 'trigger' && row.sql) {
      const list = triggersByTable.get(row.tbl_name) ?? [];
      list.push({ name: row.name, tableName: row.tbl_name, sql: row.sql });
      triggersByTable.set(row.tbl_name, list);
    }
  }

  const approxCounts = readApproximateRowCounts(db);
  const tables: TableSchema[] = [];
  const views: TableSchema[] = [];
  const relationships: RelationshipEdge[] = [];

  for (const row of masterRows) {
    if (row.type !== 'table' && row.type !== 'view') {
      continue;
    }

    const isView = row.type === 'view';
    const isSystem = row.name.startsWith('sqlite_');
    const quotedName = quoteIdent(row.name);

    let xinfoRows: TableXInfoRow[] = [];
    try {
      xinfoRows = db.pragma(`table_xinfo(${quotedName})`) as TableXInfoRow[];
    } catch {
      xinfoRows = [];
    }

    let fkRows: ForeignKeyListRow[] = [];
    if (!isView) {
      try {
        fkRows = db.pragma(`foreign_key_list(${quotedName})`) as ForeignKeyListRow[];
      } catch {
        fkRows = [];
      }
    }

    // Group FK rows by constraint `id` to preserve composite foreign keys accurately.
    const fkGroups = new Map<number, ForeignKeyListRow[]>();
    for (const fk of fkRows) {
      const group = fkGroups.get(fk.id) ?? [];
      group.push(fk);
      fkGroups.set(fk.id, group);
    }

    const foreignKeys: ForeignKeyRef[] = [];
    const fkByColumn = new Map<string, ForeignKeyRef[]>();

    for (const [fkId, group] of fkGroups.entries()) {
      group.sort((a, b) => a.seq - b.seq);
      const toTable = group[0].table;

      // SQLite allows omitting the referenced column name when referencing the parent's PRIMARY KEY.
      let parentPkCols: string[] | null = null;
      const resolveTargetColumn = (fkRow: ForeignKeyListRow): string => {
        if (fkRow.to) {
          return fkRow.to;
        }
        if (parentPkCols === null) {
          try {
            const targetCols = db.pragma(`table_xinfo(${quoteIdent(toTable)})`) as TableXInfoRow[];
            parentPkCols = targetCols
              .filter((c) => c.pk > 0)
              .sort((a, b) => a.pk - b.pk)
              .map((c) => c.name);
          } catch {
            parentPkCols = [];
          }
        }
        return parentPkCols[fkRow.seq] ?? fkRow.from;
      };

      const fromColumns: string[] = [];
      const toColumns: string[] = [];

      for (const fkRow of group) {
        const targetCol = resolveTargetColumn(fkRow);
        const ref: ForeignKeyRef = {
          id: fkId,
          seq: fkRow.seq,
          fromColumn: fkRow.from,
          toTable,
          toColumn: targetCol,
          onUpdate: fkRow.on_update,
          onDelete: fkRow.on_delete,
        };
        foreignKeys.push(ref);
        const colRefs = fkByColumn.get(fkRow.from) ?? [];
        colRefs.push(ref);
        fkByColumn.set(fkRow.from, colRefs);
        fromColumns.push(fkRow.from);
        toColumns.push(targetCol);
      }

      relationships.push({
        id: `${row.name}:${fkId}:${toTable}`,
        fromTable: row.name,
        fromColumns,
        toTable,
        toColumns,
        onUpdate: group[0].on_update,
        onDelete: group[0].on_delete,
      });
    }

    const columns: ColumnSchema[] = xinfoRows
      .filter((col) => col.hidden !== 1) // Hide internal virtual-table hidden cols; keep generated cols (2, 3)
      .map((col) => ({
        cid: col.cid,
        name: col.name,
        type: col.type || 'ANY',
        notNull: col.notnull === 1,
        defaultValue: col.dflt_value,
        pkPosition: col.pk,
        isGenerated: col.hidden === 2 || col.hidden === 3,
        isHidden: col.hidden !== 0,
        foreignKeys: fkByColumn.get(col.name) ?? [],
      }));

    const primaryKeyColumns = columns
      .filter((c) => c.pkPosition > 0)
      .sort((a, b) => a.pkPosition - b.pkPosition)
      .map((c) => c.name);

    const indexes: IndexSchema[] = [];
    if (!isView) {
      try {
        const idxList = db.pragma(`index_list(${quotedName})`) as IndexListRow[];
        for (const idx of idxList) {
          const idxInfo = db.pragma(`index_info(${quoteIdent(idx.name)})`) as IndexInfoRow[];
          idxInfo.sort((a, b) => a.seqno - b.seqno);
          indexes.push({
            name: idx.name,
            unique: idx.unique === 1,
            origin: idx.origin,
            partial: idx.partial === 1,
            columns: idxInfo.map((i) => i.name ?? '<expr>'),
            sql: indexSqlByName.get(idx.name) ?? null,
          });
        }
      } catch {
        // Ignore index inspection error on virtual/special tables
      }
    }

    const tableSchema: TableSchema = {
      name: row.name,
      type: isView ? 'view' : 'table',
      sql: row.sql ?? '',
      withoutRowId: isView ? true : detectWithoutRowId(db, row.name, row.sql ?? ''),
      isSystem,
      columns,
      primaryKeyColumns,
      foreignKeys,
      indexes,
      triggers: triggersByTable.get(row.name) ?? [],
      estimatedRowCount: approxCounts.get(row.name) ?? null,
    };

    if (isView) {
      views.push(tableSchema);
    } else {
      tables.push(tableSchema);
    }
  }

  let fileSizeBytes = 0;
  try {
    fileSizeBytes = fs.statSync(options.filePath).size;
  } catch {
    fileSizeBytes = 0;
  }

  return {
    filePath: options.filePath,
    fileName: path.basename(options.filePath),
    fileSizeBytes,
    sqliteVersion: versionRow.version,
    isEncrypted: options.isEncrypted,
    cipherUsed: options.cipherUsed,
    readonly: Boolean(options.readonly),
    foreignKeysEnabled,
    tables,
    views,
    relationships,
  };
}
