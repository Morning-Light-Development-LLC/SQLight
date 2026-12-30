// SPDX-License-Identifier: AGPL-3.0-or-later
import type { WebviewRequest } from './protocol';
import type {
  CellInputValue,
  CellValue,
  CipherProfile,
  DatabaseEncryptionConfig,
  FilterOperator,
  FilterSpec,
  RowIdentifier,
  SortSpec,
  StagedOperation,
} from './types';

const MAX_SQL_LENGTH = 5 * 1024 * 1024; // 5 MB
const MAX_PASSPHRASE_LENGTH = 64 * 1024; // 64 KB
const MAX_FILTERS = 50;
const MAX_OPERATIONS = 10_000;
const MAX_ROW_IDS = 5_000;
const MAX_EXPORT_ROWS = 50_000;
const MAX_EXPORT_COLUMNS = 2_000;
const MAX_PAGE_SIZE = 5_000;
const MAX_PAGE = 1_000_000;
const MAX_QUERY_ROWS = 50_000;
const MAX_QUERY_OFFSET = 10_000_000;
const MAX_CUSTOM_PRAGMAS = 32;
const MAX_OBJECT_KEYS = 2_000;

const VALID_CIPHERS = new Set<CipherProfile>([
  'sqlcipher4',
  'sqlcipher3',
  'sqlcipher2',
  'sqlcipher1',
  'chacha20',
  'aes128cbc',
  'aes256cbc',
  'ascon128',
  'rc4',
  'custom',
]);

const VALID_FILTER_OPERATORS = new Set<FilterOperator>([
  'contains',
  'equals',
  'startsWith',
  'gt',
  'lt',
  'isNull',
  'isNotNull',
]);

function fail(message: string): never {
  throw new Error(`Invalid IPC request: ${message}`);
}

function isPlainRecord(val: unknown): val is Record<string, unknown> {
  if (typeof val !== 'object' || val === null || Array.isArray(val)) {
    return false;
  }
  const proto = Object.getPrototypeOf(val);
  return proto === Object.prototype || proto === null;
}

function requireString(val: unknown, field: string, maxLen = 4096): string {
  if (typeof val !== 'string') {
    fail(`"${field}" must be a string.`);
  }
  if (val.length > maxLen) {
    fail(`"${field}" exceeds maximum length (${maxLen}).`);
  }
  return val;
}

function requireNonEmptyString(val: unknown, field: string, maxLen = 4096): string {
  const s = requireString(val, field, maxLen);
  if (s.length === 0) {
    fail(`"${field}" must not be empty.`);
  }
  return s;
}

function requireBoolean(val: unknown, field: string): boolean {
  if (typeof val !== 'boolean') {
    fail(`"${field}" must be a boolean.`);
  }
  return val;
}

function clampInt(val: unknown, field: string, min: number, max: number, fallback?: number): number {
  if (val === undefined && fallback !== undefined) {
    return fallback;
  }
  if (typeof val !== 'number' || !Number.isFinite(val)) {
    fail(`"${field}" must be a finite number.`);
  }
  return Math.max(min, Math.min(max, Math.trunc(val)));
}

function validateCellInputValue(val: unknown, field: string): CellInputValue {
  if (!isPlainRecord(val)) {
    fail(`"${field}" must be an object.`);
  }
  switch (val.kind) {
    case 'null':
      return { kind: 'null' };
    case 'text':
      return { kind: 'text', value: requireString(val.value, `${field}.value`, MAX_SQL_LENGTH) };
    case 'number':
      if (typeof val.value === 'number') {
        if (!Number.isFinite(val.value)) {
          fail(`"${field}.value" must be finite.`);
        }
        return { kind: 'number', value: val.value };
      }
      if (typeof val.value === 'string' && val.value.length <= 128) {
        return { kind: 'number', value: val.value };
      }
      fail(`"${field}.value" must be a finite number or numeric string.`);
    case 'blob':
      return { kind: 'blob', hex: requireString(val.hex, `${field}.hex`, MAX_SQL_LENGTH * 2) };
    default:
      fail(`Unsupported cell input kind in "${field}".`);
  }
}

function validateCellInputRecord(
  val: unknown,
  field: string
): Record<string, CellInputValue> {
  if (!isPlainRecord(val)) {
    fail(`"${field}" must be an object.`);
  }
  const keys = Object.keys(val);
  if (keys.length > MAX_OBJECT_KEYS) {
    fail(`"${field}" has too many keys.`);
  }
  const out: Record<string, CellInputValue> = Object.create(null);
  for (const key of keys) {
    if (key.length === 0 || key.length > 1024 || key.includes('\0')) {
      fail(`Invalid key in "${field}".`);
    }
    out[key] = validateCellInputValue(val[key], `${field}.${key}`);
  }
  return out;
}

function validateRowIdentifier(val: unknown, field: string): RowIdentifier {
  if (!isPlainRecord(val)) {
    fail(`"${field}" must be an object.`);
  }
  if (val.kind === 'rowid') {
    const rowid = requireNonEmptyString(val.rowid, `${field}.rowid`, 64);
    if (!/^[+-]?\d+$/.test(rowid)) {
      fail(`"${field}.rowid" must be an integer string.`);
    }
    return { kind: 'rowid', rowid };
  }
  if (val.kind === 'pk') {
    return { kind: 'pk', values: validateCellInputRecord(val.values, `${field}.values`) };
  }
  fail(`Invalid row identifier kind in "${field}".`);
}

function validateSortSpec(val: unknown): SortSpec | null | undefined {
  if (val === undefined || val === null) {
    return val;
  }
  if (!isPlainRecord(val)) {
    fail('"sort" must be an object.');
  }
  const column = requireNonEmptyString(val.column, 'sort.column', 1024);
  if (val.direction !== 'asc' && val.direction !== 'desc') {
    fail('"sort.direction" must be "asc" or "desc".');
  }
  return { column, direction: val.direction };
}

function validateFilterSpec(val: unknown, field: string): FilterSpec {
  if (!isPlainRecord(val)) {
    fail(`"${field}" must be an object.`);
  }
  const column =
    val.column === null ? null : requireNonEmptyString(val.column, `${field}.column`, 1024);
  if (typeof val.operator !== 'string' || !VALID_FILTER_OPERATORS.has(val.operator as FilterOperator)) {
    fail(`Unsupported filter operator in "${field}".`);
  }
  const value = requireString(val.value, `${field}.value`, 4096);
  return { column, operator: val.operator as FilterOperator, value };
}

function validateEncryptionConfig(val: unknown): DatabaseEncryptionConfig {
  if (!isPlainRecord(val)) {
    fail('"config" must be an object.');
  }
  const passphrase = requireString(val.passphrase, 'config.passphrase', MAX_PASSPHRASE_LENGTH);
  if (passphrase.includes('\0')) {
    fail('"config.passphrase" must not contain NUL bytes.');
  }
  if (typeof val.cipher !== 'string' || !VALID_CIPHERS.has(val.cipher as CipherProfile)) {
    fail('"config.cipher" is not a supported cipher profile.');
  }
  const isRawHexKey =
    val.isRawHexKey === undefined ? undefined : requireBoolean(val.isRawHexKey, 'config.isRawHexKey');

  let customPragmas: Record<string, string | number> | undefined;
  if (val.customPragmas !== undefined) {
    if (!isPlainRecord(val.customPragmas)) {
      fail('"config.customPragmas" must be an object.');
    }
    const keys = Object.keys(val.customPragmas);
    if (keys.length > MAX_CUSTOM_PRAGMAS) {
      fail('"config.customPragmas" has too many entries.');
    }
    customPragmas = Object.create(null) as Record<string, string | number>;
    for (const k of keys) {
      const v = val.customPragmas[k];
      if (typeof v === 'number') {
        if (!Number.isFinite(v)) {
          fail(`Invalid numeric custom pragma value for "${k}".`);
        }
        customPragmas[k] = v;
      } else if (typeof v === 'string' && v.length <= 256) {
        customPragmas[k] = v;
      } else {
        fail(`Invalid custom pragma value for "${k}".`);
      }
    }
  }

  return {
    passphrase,
    isRawHexKey,
    cipher: val.cipher as CipherProfile,
    customPragmas,
  };
}

function validateStagedOperation(val: unknown, idx: number): StagedOperation {
  if (!isPlainRecord(val)) {
    fail(`"operations[${idx}]" must be an object.`);
  }
  const id = requireNonEmptyString(val.id, `operations[${idx}].id`, 128);
  const tableName = requireNonEmptyString(val.tableName, `operations[${idx}].tableName`, 1024);

  if (val.kind === 'insert') {
    return {
      id,
      kind: 'insert',
      tableName,
      values: validateCellInputRecord(val.values, `operations[${idx}].values`),
    };
  }
  if (val.kind === 'update') {
    const expectedValues =
      val.expectedValues === undefined
        ? undefined
        : validateCellInputRecord(val.expectedValues, `operations[${idx}].expectedValues`);
    return {
      id,
      kind: 'update',
      tableName,
      rowId: validateRowIdentifier(val.rowId, `operations[${idx}].rowId`),
      changes: validateCellInputRecord(val.changes, `operations[${idx}].changes`),
      expectedValues,
    };
  }
  if (val.kind === 'delete') {
    const expectedValues =
      val.expectedValues === undefined
        ? undefined
        : validateCellInputRecord(val.expectedValues, `operations[${idx}].expectedValues`);
    return {
      id,
      kind: 'delete',
      tableName,
      rowId: validateRowIdentifier(val.rowId, `operations[${idx}].rowId`),
      expectedValues,
    };
  }
  fail(`Unsupported operation kind in "operations[${idx}]".`);
}

function validateCellValue(val: unknown, field: string): CellValue {
  if (!isPlainRecord(val)) {
    fail(`"${field}" must be a CellValue object.`);
  }
  switch (val.kind) {
    case 'null':
      return { kind: 'null' };
    case 'integer':
      return { kind: 'integer', value: requireString(val.value, `${field}.value`, 64) };
    case 'real':
      if (typeof val.value !== 'number' || !Number.isFinite(val.value)) {
        fail(`"${field}.value" must be a finite number.`);
      }
      return { kind: 'real', value: val.value };
    case 'text':
      return {
        kind: 'text',
        value: requireString(val.value, `${field}.value`, MAX_SQL_LENGTH),
        truncated: typeof val.truncated === 'boolean' ? val.truncated : undefined,
        byteLength: typeof val.byteLength === 'number' ? val.byteLength : undefined,
      };
    case 'blob':
      return {
        kind: 'blob',
        previewHex: requireString(val.previewHex, `${field}.previewHex`, MAX_SQL_LENGTH),
        byteLength: clampInt(val.byteLength, `${field}.byteLength`, 0, Number.MAX_SAFE_INTEGER),
        truncated: typeof val.truncated === 'boolean' ? val.truncated : undefined,
      };
    default:
      fail(`Unsupported CellValue kind in "${field}".`);
  }
}

/**
 * Runtime-validates and sanitizes an untrusted RPC request arriving from the Webview.
 * Throws an Error with a safe message on any structural or bounds violation.
 */
export function validateWebviewRequest(raw: unknown): WebviewRequest {
  if (!isPlainRecord(raw) || typeof raw.type !== 'string') {
    fail('Request must be a typed object.');
  }

  switch (raw.type) {
    case 'ready':
      return { type: 'ready' };

    case 'unlock':
      return {
        type: 'unlock',
        config: validateEncryptionConfig(raw.config),
        rememberInKeychain: requireBoolean(raw.rememberInKeychain, 'rememberInKeychain'),
      };

    case 'forgetPassphrase':
      return { type: 'forgetPassphrase' };

    case 'getSchema':
      return { type: 'getSchema' };

    case 'getTableCount':
      return {
        type: 'getTableCount',
        tableName: requireNonEmptyString(raw.tableName, 'tableName', 1024),
      };

    case 'fetchRows': {
      if (!isPlainRecord(raw.payload)) {
        fail('"payload" must be an object.');
      }
      const p = raw.payload;
      let filters: FilterSpec[] | undefined;
      if (p.filters !== undefined) {
        if (!Array.isArray(p.filters) || p.filters.length > MAX_FILTERS) {
          fail(`"payload.filters" must be an array of at most ${MAX_FILTERS} items.`);
        }
        filters = p.filters.map((f, i) => validateFilterSpec(f, `payload.filters[${i}]`));
      }
      const filter =
        p.filter === undefined || p.filter === null
          ? p.filter
          : validateFilterSpec(p.filter, 'payload.filter');

      return {
        type: 'fetchRows',
        payload: {
          tableName: requireNonEmptyString(p.tableName, 'payload.tableName', 1024),
          page: clampInt(p.page, 'payload.page', 0, MAX_PAGE),
          pageSize: clampInt(p.pageSize, 'payload.pageSize', 1, MAX_PAGE_SIZE),
          sort: validateSortSpec(p.sort),
          filter,
          filters,
        },
      };
    }

    case 'getCellValue':
      return {
        type: 'getCellValue',
        tableName: requireNonEmptyString(raw.tableName, 'tableName', 1024),
        columnName: requireNonEmptyString(raw.columnName, 'columnName', 1024),
        rowId: validateRowIdentifier(raw.rowId, 'rowId'),
      };

    case 'exportCellValue':
      return {
        type: 'exportCellValue',
        tableName: requireNonEmptyString(raw.tableName, 'tableName', 1024),
        columnName: requireNonEmptyString(raw.columnName, 'columnName', 1024),
        rowId: validateRowIdentifier(raw.rowId, 'rowId'),
      };

    case 'lookupForeignKey': {
      if (!isPlainRecord(raw.payload)) {
        fail('"payload" must be an object.');
      }
      return {
        type: 'lookupForeignKey',
        payload: {
          toTable: requireNonEmptyString(raw.payload.toTable, 'payload.toTable', 1024),
          criteria: validateCellInputRecord(raw.payload.criteria, 'payload.criteria'),
        },
      };
    }

    case 'analyzeDeleteImpact': {
      if (!Array.isArray(raw.rowIds) || raw.rowIds.length > MAX_ROW_IDS) {
        fail(`"rowIds" must be an array of at most ${MAX_ROW_IDS} items.`);
      }
      return {
        type: 'analyzeDeleteImpact',
        tableName: requireNonEmptyString(raw.tableName, 'tableName', 1024),
        rowIds: raw.rowIds.map((r, i) => validateRowIdentifier(r, `rowIds[${i}]`)),
      };
    }

    case 'applyChanges': {
      if (!Array.isArray(raw.operations) || raw.operations.length > MAX_OPERATIONS) {
        fail(`"operations" must be an array of at most ${MAX_OPERATIONS} items.`);
      }
      return {
        type: 'applyChanges',
        operations: raw.operations.map((op, i) => validateStagedOperation(op, i)),
      };
    }

    case 'executeQuery':
      return {
        type: 'executeQuery',
        sql: requireString(raw.sql, 'sql', MAX_SQL_LENGTH),
        maxRows:
          raw.maxRows === undefined
            ? undefined
            : clampInt(raw.maxRows, 'maxRows', 1, MAX_QUERY_ROWS),
        offset:
          raw.offset === undefined
            ? undefined
            : clampInt(raw.offset, 'offset', 0, MAX_QUERY_OFFSET),
      };

    case 'explainQuery':
      return {
        type: 'explainQuery',
        sql: requireString(raw.sql, 'sql', MAX_SQL_LENGTH),
      };

    case 'cancelQuery':
      return { type: 'cancelQuery' };

    case 'setForeignKeys':
      return {
        type: 'setForeignKeys',
        enabled: requireBoolean(raw.enabled, 'enabled'),
      };

    case 'setReadOnly':
      return {
        type: 'setReadOnly',
        readonly: requireBoolean(raw.readonly, 'readonly'),
      };

    case 'exportData': {
      if (raw.format !== 'csv' && raw.format !== 'json') {
        fail('"format" must be "csv" or "json".');
      }
      if (!Array.isArray(raw.columns) || raw.columns.length > MAX_EXPORT_COLUMNS) {
        fail(`"columns" must be an array of at most ${MAX_EXPORT_COLUMNS} items.`);
      }
      if (!Array.isArray(raw.rows) || raw.rows.length > MAX_EXPORT_ROWS) {
        fail(`"rows" must be an array of at most ${MAX_EXPORT_ROWS} items.`);
      }
      const columns = raw.columns.map((c, i) => requireString(c, `columns[${i}]`, 1024));
      const rows = raw.rows.map((row, rIdx) => {
        if (!Array.isArray(row) || row.length > MAX_EXPORT_COLUMNS) {
          fail(`"rows[${rIdx}]" must be an array.`);
        }
        return row.map((cell, cIdx) => validateCellValue(cell, `rows[${rIdx}][${cIdx}]`));
      });
      return {
        type: 'exportData',
        format: raw.format,
        columns,
        rows,
        defaultName: requireString(raw.defaultName, 'defaultName', 256),
      };
    }

    case 'exportTable': {
      if (raw.format !== 'csv' && raw.format !== 'json') {
        fail('"format" must be "csv" or "json".');
      }
      return {
        type: 'exportTable',
        tableName: requireNonEmptyString(raw.tableName, 'tableName', 1024),
        format: raw.format,
        sort: validateSortSpec(raw.sort),
      };
    }

    case 'notifyDirtyState':
      return {
        type: 'notifyDirtyState',
        hasPendingChanges: requireBoolean(raw.hasPendingChanges, 'hasPendingChanges'),
        pendingCount: clampInt(raw.pendingCount, 'pendingCount', 0, MAX_OPERATIONS),
      };

    default:
      fail(`Unsupported request type "${raw.type}".`);
  }
}
