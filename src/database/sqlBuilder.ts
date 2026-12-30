// SPDX-License-Identifier: AGPL-3.0-or-later
import { escapeLikePattern, quoteIdent } from '../shared/sqlIdentifiers';
import type {
  CellInputValue,
  CellValue,
  ColumnSchema,
  FilterSpec,
  RowIdentifier,
  SortSpec,
  StagedOperation,
  TableSchema,
} from '../shared/types';

/** Maximum characters returned inline for TEXT cells in grid previews. */
export const MAX_PREVIEW_TEXT_CHARS = 512;
/** Maximum bytes returned inline (as hex) for BLOB cells in grid previews. */
export const MAX_PREVIEW_BLOB_BYTES = 64;

export interface ParameterizedSql {
  readonly sql: string;
  readonly params: readonly unknown[];
}

/**
 * Converts a CellInputValue into a native better-sqlite3 bind parameter.
 */
export function toSqliteBindParam(val: CellInputValue): string | number | bigint | Buffer | null {
  switch (val.kind) {
    case 'null':
      return null;
    case 'text':
      return val.value;
    case 'number': {
      if (typeof val.value === 'number') {
        if (!Number.isFinite(val.value)) {
          throw new Error('Numeric cell value must be finite.');
        }
        return val.value;
      }
      const trimmed = val.value.trim();
      if (/^[+-]?\d+$/.test(trimmed)) {
        const asBigInt = BigInt(trimmed);
        if (asBigInt >= BigInt(Number.MIN_SAFE_INTEGER) && asBigInt <= BigInt(Number.MAX_SAFE_INTEGER)) {
          return Number(asBigInt);
        }
        return asBigInt;
      }
      const parsed = Number(trimmed);
      if (!Number.isFinite(parsed)) {
        throw new Error(`Invalid numeric value: "${val.value}"`);
      }
      return parsed;
    }
    case 'blob': {
      const cleaned = val.hex.replace(/\s+/g, '');
      if (cleaned.length > 0 && (!/^[0-9a-fA-F]+$/.test(cleaned) || cleaned.length % 2 !== 0)) {
        throw new Error('BLOB hex input must contain an even number of hexadecimal digits.');
      }
      return Buffer.from(cleaned, 'hex');
    }
  }
}

/**
 * Converts a raw SQLite value (returned with `safeIntegers(true)`) into a serialized `CellValue`.
 */
export function rawValueToCellValue(raw: unknown): CellValue {
  if (raw === null || raw === undefined) {
    return { kind: 'null' };
  }
  if (typeof raw === 'bigint') {
    return { kind: 'integer', value: raw.toString() };
  }
  if (typeof raw === 'number') {
    if (Number.isInteger(raw)) {
      return { kind: 'integer', value: String(raw) };
    }
    return { kind: 'real', value: raw };
  }
  if (Buffer.isBuffer(raw) || raw instanceof Uint8Array) {
    const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
    const preview = buf.subarray(0, MAX_PREVIEW_BLOB_BYTES).toString('hex').toUpperCase();
    return {
      kind: 'blob',
      previewHex: preview,
      byteLength: buf.byteLength,
    };
  }
  const text = String(raw);
  if (text.length > MAX_PREVIEW_TEXT_CHARS) {
    return {
      kind: 'text',
      value: text.slice(0, MAX_PREVIEW_TEXT_CHARS),
      truncated: true,
      byteLength: Buffer.byteLength(text, 'utf8'),
    };
  }
  return { kind: 'text', value: text };
}

/**
 * Builds SQL expressions that truncate oversized TEXT and BLOB values inside SQLite
 * itself so multi-megabyte cells are never loaded into JS memory during grid pagination.
 */
function buildPreviewColumnSelects(columns: readonly ColumnSchema[]): string[] {
  const selects: string[] = [];
  for (let i = 0; i < columns.length; i++) {
    const colExpr = quoteIdent(columns[i].name);
    selects.push(
      `CASE
         WHEN typeof(${colExpr}) = 'blob' THEN hex(substr(${colExpr}, 1, ${MAX_PREVIEW_BLOB_BYTES}))
         WHEN typeof(${colExpr}) = 'text' AND length(${colExpr}) > ${MAX_PREVIEW_TEXT_CHARS} THEN substr(${colExpr}, 1, ${MAX_PREVIEW_TEXT_CHARS})
         ELSE ${colExpr}
       END AS "__c_${i}"`,
      `typeof(${colExpr}) AS "__t_${i}"`,
      `CASE
         WHEN typeof(${colExpr}) = 'blob' THEN length(${colExpr})
         WHEN typeof(${colExpr}) = 'text' AND length(${colExpr}) > ${MAX_PREVIEW_TEXT_CHARS} THEN octet_length(${colExpr})
         ELSE NULL
       END AS "__len_${i}"`
    );
  }
  return selects;
}

/**
 * Reconstructs a `CellValue` from the preview projection columns (`__c_i`, `__t_i`, `__len_i`).
 */
export function previewProjectionToCellValue(
  row: Record<string, unknown>,
  colIndex: number
): CellValue {
  const rawType = row[`__t_${colIndex}`];
  const rawVal = row[`__c_${colIndex}`];
  const rawLen = row[`__len_${colIndex}`];

  if (rawType === 'null' || rawVal === null || rawVal === undefined) {
    return { kind: 'null' };
  }
  if (rawType === 'blob') {
    const byteLength = typeof rawLen === 'bigint' ? Number(rawLen) : Number(rawLen ?? 0);
    return {
      kind: 'blob',
      previewHex: String(rawVal ?? '').toUpperCase(),
      byteLength,
    };
  }
  if (rawType === 'integer') {
    return { kind: 'integer', value: String(rawVal) };
  }
  if (rawType === 'real') {
    return { kind: 'real', value: Number(rawVal) };
  }
  // text
  const str = String(rawVal);
  if (rawLen !== null && rawLen !== undefined) {
    return {
      kind: 'text',
      value: str,
      truncated: true,
      byteLength: typeof rawLen === 'bigint' ? Number(rawLen) : Number(rawLen),
    };
  }
  return { kind: 'text', value: str };
}

/**
 * Builds a single parameterized predicate expression (without leading WHERE) from a FilterSpec.
 */
function buildSingleFilterCondition(
  table: TableSchema,
  validCols: ReadonlySet<string>,
  filter: FilterSpec
): ParameterizedSql | null {
  const params: unknown[] = [];

  if (filter.column !== null) {
    if (!validCols.has(filter.column)) {
      throw new Error(`Unknown filter column "${filter.column}" on table "${table.name}".`);
    }
    const colSql = quoteIdent(filter.column);
    switch (filter.operator) {
      case 'isNull':
        return { sql: `${colSql} IS NULL`, params: [] };
      case 'isNotNull':
        return { sql: `${colSql} IS NOT NULL`, params: [] };
      case 'equals':
        return { sql: `CAST(${colSql} AS TEXT) = ?`, params: [filter.value] };
      case 'startsWith':
        return {
          sql: `CAST(${colSql} AS TEXT) LIKE ? ESCAPE '\\'`,
          params: [`${escapeLikePattern(filter.value)}%`],
        };
      case 'contains':
        return {
          sql: `CAST(${colSql} AS TEXT) LIKE ? ESCAPE '\\'`,
          params: [`%${escapeLikePattern(filter.value)}%`],
        };
      case 'gt':
        return { sql: `${colSql} > ?`, params: [coerceComparisonValue(filter.value)] };
      case 'lt':
        return { sql: `${colSql} < ?`, params: [coerceComparisonValue(filter.value)] };
    }
  }

  // Global search across all columns
  const trimmed = filter.value.trim();
  if (!trimmed || table.columns.length === 0) {
    return null;
  }
  const likeParam = `%${escapeLikePattern(trimmed)}%`;
  const parts = table.columns.map((col) => {
    params.push(likeParam);
    return `CAST(${quoteIdent(col.name)} AS TEXT) LIKE ? ESCAPE '\\'`;
  });
  return { sql: `(${parts.join(' OR ')})`, params };
}

/** Maximum number of filter conditions permitted in a single query. */
const MAX_FILTER_CLAUSES = 50;

/**
 * Builds a parameterized WHERE clause from one or more `FilterSpec` entries (combined with AND),
 * validating column names against the table's known schema to prevent injection.
 */
export function buildFilterClause(
  table: TableSchema,
  filterOrList: FilterSpec | readonly FilterSpec[] | null | undefined
): ParameterizedSql {
  if (!filterOrList) {
    return { sql: '', params: [] };
  }

  const list = Array.isArray(filterOrList) ? filterOrList : [filterOrList];
  if (list.length === 0) {
    return { sql: '', params: [] };
  }
  if (list.length > MAX_FILTER_CLAUSES) {
    throw new Error(`Too many filter clauses (maximum ${MAX_FILTER_CLAUSES}).`);
  }

  const validCols = new Set(table.columns.map((c) => c.name));
  const conditions: string[] = [];
  const params: unknown[] = [];

  for (const item of list) {
    const cond = buildSingleFilterCondition(table, validCols, item);
    if (cond) {
      conditions.push(cond.sql);
      params.push(...cond.params);
    }
  }

  if (conditions.length === 0) {
    return { sql: '', params: [] };
  }
  return { sql: `WHERE ${conditions.join(' AND ')}`, params };
}

function coerceComparisonValue(raw: string): number | string {
  const trimmed = raw.trim();
  if (trimmed !== '' && !Number.isNaN(Number(trimmed))) {
    return Number(trimmed);
  }
  return raw;
}

/**
 * Builds a paginated SELECT statement fetching `pageSize + 1` rows so callers can detect
 * `hasMore` without needing a separate expensive `COUNT(*)` query.
 */
export function buildFetchRowsQuery(
  table: TableSchema,
  options: {
    page: number;
    pageSize: number;
    sort?: SortSpec | null;
    filter?: FilterSpec | null;
    filters?: readonly FilterSpec[];
  }
): ParameterizedSql {
  const safePage = Math.max(0, Math.trunc(options.page));
  const safePageSize = Math.min(5000, Math.max(1, Math.trunc(options.pageSize)));
  const offset = safePage * safePageSize;

  const selectCols: string[] = [];
  if (!table.withoutRowId && table.type === 'table') {
    selectCols.push('"_rowid_" AS "__sqlight_rowid"');
  }
  selectCols.push(...buildPreviewColumnSelects(table.columns));

  const combinedFilters: FilterSpec[] = [];
  if (options.filter) {
    combinedFilters.push(options.filter);
  }
  if (options.filters && options.filters.length > 0) {
    combinedFilters.push(...options.filters);
  }

  const filterClause = buildFilterClause(table, combinedFilters);
  const params: unknown[] = [...filterClause.params];

  let orderBySql = '';
  if (options.sort) {
    const colExists = table.columns.some((c) => c.name === options.sort?.column);
    if (!colExists) {
      throw new Error(`Unknown sort column "${options.sort.column}" on table "${table.name}".`);
    }
    const dir = options.sort.direction === 'desc' ? 'DESC' : 'ASC';
    orderBySql = `ORDER BY ${quoteIdent(options.sort.column)} ${dir}`;
  }

  params.push(safePageSize + 1, offset);

  const sql = `SELECT ${selectCols.join(', ')} FROM ${quoteIdent(table.name)} ${filterClause.sql} ${orderBySql} LIMIT ? OFFSET ?`;
  return { sql, params };
}

/**
 * Builds a parameterized WHERE clause uniquely identifying a row via `_rowid_` or PK columns.
 */
export function buildWhereFromRowId(
  table: TableSchema,
  rowId: RowIdentifier
): ParameterizedSql {
  if (rowId.kind === 'rowid') {
    if (table.withoutRowId) {
      throw new Error(`Table "${table.name}" is WITHOUT ROWID and requires primary key addressing.`);
    }
    return {
      sql: '"_rowid_" = ?',
      params: [toSqliteBindParam({ kind: 'number', value: rowId.rowid })],
    };
  }

  const pkCols = Object.keys(rowId.values);
  if (pkCols.length === 0) {
    throw new Error(`Row identifier for table "${table.name}" has no primary key values.`);
  }

  const validCols = new Set(table.columns.map((c) => c.name));
  const clauses: string[] = [];
  const params: unknown[] = [];

  for (const col of pkCols) {
    if (!validCols.has(col)) {
      throw new Error(`Invalid key column "${col}" for table "${table.name}".`);
    }
    const val = rowId.values[col];
    if (val.kind === 'null') {
      clauses.push(`${quoteIdent(col)} IS NULL`);
    } else {
      clauses.push(`${quoteIdent(col)} = ?`);
      params.push(toSqliteBindParam(val));
    }
  }

  return { sql: clauses.join(' AND '), params };
}

/**
 * Builds a parameterized query to fetch related records matching foreign key criteria.
 */
export function buildForeignKeyLookupQuery(
  targetTable: TableSchema,
  criteria: Readonly<Record<string, CellInputValue>>,
  limit = 100
): ParameterizedSql {
  const entries = Object.entries(criteria);
  if (entries.length === 0) {
    throw new Error('Foreign key lookup requires at least one column criterion.');
  }

  const validCols = new Set(targetTable.columns.map((c) => c.name));
  const selectCols: string[] = [];
  if (!targetTable.withoutRowId && targetTable.type === 'table') {
    selectCols.push('"_rowid_" AS "__sqlight_rowid"');
  }
  selectCols.push(...buildPreviewColumnSelects(targetTable.columns));

  const whereParts: string[] = [];
  const params: unknown[] = [];

  for (const [col, val] of entries) {
    if (!validCols.has(col)) {
      throw new Error(`Column "${col}" does not exist on target table "${targetTable.name}".`);
    }
    if (val.kind === 'null') {
      whereParts.push(`${quoteIdent(col)} IS NULL`);
    } else {
      whereParts.push(`${quoteIdent(col)} = ?`);
      params.push(toSqliteBindParam(val));
    }
  }

  params.push(limit);

  return {
    sql: `SELECT ${selectCols.join(', ')} FROM ${quoteIdent(targetTable.name)} WHERE ${whereParts.join(' AND ')} LIMIT ?`,
    params,
  };
}

/**
 * Builds optimistic concurrency predicates matching original row values captured before commit.
 * Ensures a concurrent external update or reused rowid cannot silently corrupt the wrong row.
 */
function buildExpectedValuesPredicates(
  table: TableSchema,
  expectedValues: Readonly<Record<string, CellInputValue>> | undefined
): ParameterizedSql {
  if (!expectedValues) {
    return { sql: '', params: [] };
  }
  const entries = Object.entries(expectedValues);
  if (entries.length === 0) {
    return { sql: '', params: [] };
  }

  const validCols = new Set(table.columns.map((c) => c.name));
  const clauses: string[] = [];
  const params: unknown[] = [];

  for (const [col, val] of entries) {
    if (!validCols.has(col)) {
      throw new Error(`Invalid concurrency check column "${col}" for table "${table.name}".`);
    }
    if (val.kind === 'null') {
      clauses.push(`${quoteIdent(col)} IS NULL`);
    } else {
      clauses.push(`${quoteIdent(col)} = ?`);
      params.push(toSqliteBindParam(val));
    }
  }

  return { sql: clauses.join(' AND '), params };
}

/**
 * Builds parameterized DML statements for a list of staged CRUD operations.
 */
export function buildStagedMutation(
  table: TableSchema,
  op: StagedOperation
): ParameterizedSql {
  if (table.type === 'view') {
    throw new Error(`Cannot directly modify view "${table.name}" through CRUD editor.`);
  }

  const validWritableCols = new Set(
    table.columns.filter((c) => !c.isGenerated).map((c) => c.name)
  );
  const tableSql = quoteIdent(table.name);

  if (op.kind === 'insert') {
    const cols = Object.keys(op.values);
    if (cols.length === 0) {
      return { sql: `INSERT INTO ${tableSql} DEFAULT VALUES`, params: [] };
    }
    const params: unknown[] = [];
    for (const col of cols) {
      if (!validWritableCols.has(col)) {
        throw new Error(`Column "${col}" is not writable on table "${table.name}".`);
      }
      params.push(toSqliteBindParam(op.values[col]));
    }
    const colList = cols.map(quoteIdent).join(', ');
    const placeholders = cols.map(() => '?').join(', ');
    return {
      sql: `INSERT INTO ${tableSql} (${colList}) VALUES (${placeholders})`,
      params,
    };
  }

  if (op.kind === 'update') {
    const cols = Object.keys(op.changes);
    if (cols.length === 0) {
      throw new Error('Update operation must specify at least one column change.');
    }
    const setClauses: string[] = [];
    const params: unknown[] = [];
    for (const col of cols) {
      if (!validWritableCols.has(col)) {
        throw new Error(`Column "${col}" is not writable on table "${table.name}".`);
      }
      setClauses.push(`${quoteIdent(col)} = ?`);
      params.push(toSqliteBindParam(op.changes[col]));
    }
    const where = buildWhereFromRowId(table, op.rowId);
    params.push(...where.params);

    const expected = buildExpectedValuesPredicates(table, op.expectedValues);
    const fullWhere = expected.sql ? `${where.sql} AND ${expected.sql}` : where.sql;
    params.push(...expected.params);

    return {
      sql: `UPDATE ${tableSql} SET ${setClauses.join(', ')} WHERE ${fullWhere}`,
      params,
    };
  }

  // delete
  const where = buildWhereFromRowId(table, op.rowId);
  const expected = buildExpectedValuesPredicates(table, op.expectedValues);
  const fullWhere = expected.sql ? `${where.sql} AND ${expected.sql}` : where.sql;
  return {
    sql: `DELETE FROM ${tableSql} WHERE ${fullWhere}`,
    params: [...where.params, ...expected.params],
  };
}
