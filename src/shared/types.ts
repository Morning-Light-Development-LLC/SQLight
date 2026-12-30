// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Supported encryption cipher profiles in SQLite3MultipleCiphers.
 */
export type CipherProfile =
  | 'sqlcipher4'
  | 'sqlcipher3'
  | 'sqlcipher2'
  | 'sqlcipher1'
  | 'chacha20'
  | 'aes128cbc'
  | 'aes256cbc'
  | 'ascon128'
  | 'rc4'
  | 'custom';

/**
 * Credentials and cipher parameters used to unlock an encrypted SQLite database.
 * Never persisted to plaintext logs or workspace settings.
 */
export interface DatabaseEncryptionConfig {
  readonly passphrase: string;
  readonly isRawHexKey?: boolean;
  readonly cipher: CipherProfile;
  readonly customPragmas?: Readonly<Record<string, string | number>>;
}

export interface ForeignKeyRef {
  readonly id: number;
  readonly seq: number;
  readonly fromColumn: string;
  readonly toTable: string;
  readonly toColumn: string;
  readonly onUpdate: string;
  readonly onDelete: string;
}

export interface ColumnSchema {
  readonly cid: number;
  readonly name: string;
  readonly type: string;
  readonly notNull: boolean;
  readonly defaultValue: string | null;
  /** 1-based position in PRIMARY KEY, or 0 if not part of PK. */
  readonly pkPosition: number;
  readonly isGenerated: boolean;
  readonly isHidden: boolean;
  readonly foreignKeys: readonly ForeignKeyRef[];
}

export interface IndexSchema {
  readonly name: string;
  readonly unique: boolean;
  readonly origin: string;
  readonly partial: boolean;
  readonly columns: readonly string[];
  readonly sql: string | null;
}

export interface TriggerSchema {
  readonly name: string;
  readonly tableName: string;
  readonly sql: string;
}

export interface TableSchema {
  readonly name: string;
  readonly type: 'table' | 'view';
  readonly sql: string;
  readonly withoutRowId: boolean;
  readonly isSystem: boolean;
  readonly columns: readonly ColumnSchema[];
  readonly primaryKeyColumns: readonly string[];
  readonly foreignKeys: readonly ForeignKeyRef[];
  readonly indexes: readonly IndexSchema[];
  readonly triggers: readonly TriggerSchema[];
  readonly estimatedRowCount: number | null;
}

/**
 * Directed relationship edge between two tables (supports composite foreign keys).
 */
export interface RelationshipEdge {
  readonly id: string;
  readonly fromTable: string;
  readonly fromColumns: readonly string[];
  readonly toTable: string;
  readonly toColumns: readonly string[];
  readonly onUpdate: string;
  readonly onDelete: string;
}

export interface DatabaseSchema {
  readonly filePath: string;
  readonly fileName: string;
  readonly fileSizeBytes: number;
  readonly sqliteVersion: string;
  readonly isEncrypted: boolean;
  readonly cipherUsed: CipherProfile | null;
  readonly readonly: boolean;
  readonly foreignKeysEnabled: boolean;
  readonly tables: readonly TableSchema[];
  readonly views: readonly TableSchema[];
  readonly relationships: readonly RelationshipEdge[];
}

/**
 * Structured representation of a cell value transmitted over IPC.
 * Large TEXT and BLOB values are truncated by default to preserve responsiveness.
 */
export type CellValue =
  | { readonly kind: 'null' }
  | { readonly kind: 'integer'; readonly value: string }
  | { readonly kind: 'real'; readonly value: number }
  | { readonly kind: 'text'; readonly value: string; readonly truncated?: boolean; readonly byteLength?: number }
  | { readonly kind: 'blob'; readonly previewHex: string; readonly byteLength: number; readonly truncated?: boolean };

/**
 * User-supplied cell input when creating or updating a record.
 */
export type CellInputValue =
  | { readonly kind: 'null' }
  | { readonly kind: 'text'; readonly value: string }
  | { readonly kind: 'number'; readonly value: number | string }
  | { readonly kind: 'blob'; readonly hex: string };

/**
 * Row addressing key supporting both standard rowid tables and WITHOUT ROWID tables.
 */
export type RowIdentifier =
  | { readonly kind: 'rowid'; readonly rowid: string }
  | { readonly kind: 'pk'; readonly values: Readonly<Record<string, CellInputValue>> };

export interface TableRow {
  readonly rowId: RowIdentifier | null;
  readonly cells: readonly CellValue[];
}

export interface SortSpec {
  readonly column: string;
  readonly direction: 'asc' | 'desc';
}

export type FilterOperator = 'contains' | 'equals' | 'startsWith' | 'gt' | 'lt' | 'isNull' | 'isNotNull';

export interface FilterSpec {
  readonly column: string | null; // null = search across all visible columns
  readonly operator: FilterOperator;
  readonly value: string;
}

export interface FetchRowsRequest {
  readonly tableName: string;
  readonly page: number;
  readonly pageSize: number;
  readonly sort?: SortSpec | null;
  readonly filter?: FilterSpec | null;
  readonly filters?: readonly FilterSpec[];
}

export interface FetchRowsResponse {
  readonly tableName: string;
  readonly columns: readonly ColumnSchema[];
  readonly rows: readonly TableRow[];
  readonly page: number;
  readonly pageSize: number;
  readonly hasMore: boolean;
  readonly totalCount: number | null;
  readonly durationMs: number;
}

export type StagedOperation =
  | {
      readonly id: string;
      readonly kind: 'insert';
      readonly tableName: string;
      readonly values: Readonly<Record<string, CellInputValue>>;
    }
  | {
      readonly id: string;
      readonly kind: 'update';
      readonly tableName: string;
      readonly rowId: RowIdentifier;
      readonly changes: Readonly<Record<string, CellInputValue>>;
      /** Optional original column values captured at stage time for optimistic concurrency checks. */
      readonly expectedValues?: Readonly<Record<string, CellInputValue>>;
    }
  | {
      readonly id: string;
      readonly kind: 'delete';
      readonly tableName: string;
      readonly rowId: RowIdentifier;
      /** Optional original column values captured at stage time for optimistic concurrency checks. */
      readonly expectedValues?: Readonly<Record<string, CellInputValue>>;
    };

export interface RelatedRecordRequest {
  readonly toTable: string;
  readonly criteria: Readonly<Record<string, CellInputValue>>;
}

export interface RelatedRecordResult {
  readonly table: TableSchema;
  readonly rows: readonly TableRow[];
  readonly criteria: Readonly<Record<string, CellInputValue>>;
}

export interface DeleteImpactGroup {
  readonly tableName: string;
  readonly viaRelationship: string;
  readonly onDeleteAction: string;
  readonly blocksDelete: boolean;
  readonly rowCount: number;
}

export interface DeleteImpactAnalysis {
  readonly tableName: string;
  readonly targetCount: number;
  readonly groups: readonly DeleteImpactGroup[];
  readonly hasBlockingReferences: boolean;
  readonly totalAssociatedDeletes: number;
  readonly truncated: boolean;
  /** Leaf-first ordered delete operations covering dependent rows followed by the target rows. */
  readonly cascadeOperations: readonly Extract<StagedOperation, { kind: 'delete' }>[];
}

export interface QueryResult {
  readonly sql: string;
  readonly columns: readonly string[];
  readonly rows: readonly (readonly CellValue[])[];
  readonly rowsAffected: number;
  readonly lastInsertRowid: string | null;
  readonly durationMs: number;
  readonly hasMore: boolean;
  readonly isWrite: boolean;
  readonly schemaChanged: boolean;
  readonly sourceTable: string | null;
}

export interface ExtensionSettings {
  readonly defaultPageSize: number;
  readonly maxQueryRows: number;
  readonly enableForeignKeysByDefault: boolean;
  readonly autoCommitByDefault: boolean;
  readonly cacheSizeMB: number;
  readonly csvNeutralizeFormulas: boolean;
}

export type SqlightErrorCode =
  | 'ENCRYPTED_DB_REQUIRED'
  | 'INVALID_PASSPHRASE'
  | 'QUERY_CANCELLED'
  | 'CONSTRAINT_VIOLATION'
  | 'CONFLICT'
  | 'DATABASE_LOCKED'
  | 'DATABASE_READONLY'
  | 'NOT_FOUND'
  | 'VALIDATION_ERROR'
  | 'INTERNAL_ERROR';

export interface SqlightErrorPayload {
  readonly code: SqlightErrorCode;
  readonly message: string;
  readonly details?: string;
}

export type WebviewTab = 'data' | 'schema' | 'relationships' | 'sql';
