// SPDX-License-Identifier: AGPL-3.0-or-later
import type { CellInputValue, CellValue, RowIdentifier, StagedOperation } from './types';

/**
 * Safely quotes a SQLite identifier (table, view, or column name) using double quotes.
 * Escapes internal double quotes by doubling them per SQL standard.
 */
export function quoteIdent(identifier: string): string {
  if (!identifier || identifier.includes('\0')) {
    throw new Error('Invalid SQLite identifier.');
  }
  return `"${identifier.replace(/"/g, '""')}"`;
}

/**
 * Converts a display CellValue into a CellInputValue suitable for parameter binding.
 */
export function cellValueToInput(cell: CellValue): CellInputValue {
  switch (cell.kind) {
    case 'null':
      return { kind: 'null' };
    case 'integer':
      return { kind: 'number', value: cell.value };
    case 'real':
      return { kind: 'number', value: cell.value };
    case 'text':
      return { kind: 'text', value: cell.value };
    case 'blob':
      return { kind: 'blob', hex: cell.previewHex };
  }
}

/**
 * Formats a CellInputValue as a readable SQL literal for preview display ONLY.
 * Never execute preview strings directly — always execute parameterized SQL.
 */
export function formatSqlLiteralForPreview(val: CellInputValue): string {
  switch (val.kind) {
    case 'null':
      return 'NULL';
    case 'number':
      return String(val.value);
    case 'text':
      return `'${val.value.replace(/'/g, "''")}'`;
    case 'blob':
      return `X'${val.hex.replace(/[^0-9a-fA-F]/g, '')}'`;
  }
}

/**
 * Generates human-readable SQL preview lines for staged CRUD operations.
 */
export function formatStagedOperationsPreview(operations: readonly StagedOperation[]): string {
  if (operations.length === 0) {
    return '-- No pending changes';
  }

  const lines: string[] = ['BEGIN IMMEDIATE;'];

  for (const op of operations) {
    const table = quoteIdent(op.tableName);
    if (op.kind === 'insert') {
      const cols = Object.keys(op.values);
      if (cols.length === 0) {
        lines.push(`INSERT INTO ${table} DEFAULT VALUES;`);
      } else {
        const colSql = cols.map(quoteIdent).join(', ');
        const valSql = cols.map((c) => formatSqlLiteralForPreview(op.values[c])).join(', ');
        lines.push(`INSERT INTO ${table} (${colSql}) VALUES (${valSql});`);
      }
    } else if (op.kind === 'update') {
      const cols = Object.keys(op.changes);
      const setSql = cols
        .map((c) => `${quoteIdent(c)} = ${formatSqlLiteralForPreview(op.changes[c])}`)
        .join(', ');
      const whereSql = formatRowIdentifierWherePreview(op.rowId);
      lines.push(`UPDATE ${table} SET ${setSql} WHERE ${whereSql};`);
    } else if (op.kind === 'delete') {
      const whereSql = formatRowIdentifierWherePreview(op.rowId);
      lines.push(`DELETE FROM ${table} WHERE ${whereSql};`);
    }
  }

  lines.push('COMMIT;');
  return lines.join('\n');
}

function formatRowIdentifierWherePreview(rowId: RowIdentifier): string {
  if (rowId.kind === 'rowid') {
    return `"_rowid_" = ${rowId.rowid}`;
  }
  return Object.entries(rowId.values)
    .map(([col, val]) =>
      val.kind === 'null'
        ? `${quoteIdent(col)} IS NULL`
        : `${quoteIdent(col)} = ${formatSqlLiteralForPreview(val)}`
    )
    .join(' AND ');
}

/**
 * Produces a stable string key for a RowIdentifier so staged edits can track rows accurately.
 */
export function serializeRowIdentifier(rowId: RowIdentifier): string {
  if (rowId.kind === 'rowid') {
    return `rowid:${rowId.rowid}`;
  }
  const sorted = Object.keys(rowId.values)
    .sort()
    .map((k) => `${k}=${JSON.stringify(rowId.values[k])}`)
    .join('&');
  return `pk:${sorted}`;
}

/**
 * Escapes LIKE wildcard characters (`%`, `_`, `\`) for safe ESCAPE '\' matching.
 */
export function escapeLikePattern(input: string): string {
  return input.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}
