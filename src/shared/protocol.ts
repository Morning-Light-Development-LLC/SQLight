// SPDX-License-Identifier: AGPL-3.0-or-later
import type {
  CellValue,
  DatabaseEncryptionConfig,
  DatabaseSchema,
  DeleteImpactAnalysis,
  ExtensionSettings,
  FetchRowsRequest,
  FetchRowsResponse,
  QueryResult,
  RelatedRecordRequest,
  RelatedRecordResult,
  RowIdentifier,
  SortSpec,
  SqlightErrorPayload,
  StagedOperation,
  WebviewTab,
} from './types';

/**
 * RPC requests sent from the Webview to the VS Code Extension Host.
 */
export type WebviewRequest =
  | { readonly type: 'ready' }
  | { readonly type: 'unlock'; readonly config: DatabaseEncryptionConfig; readonly rememberInKeychain: boolean }
  | { readonly type: 'forgetPassphrase' }
  | { readonly type: 'getSchema' }
  | { readonly type: 'getTableCount'; readonly tableName: string }
  | { readonly type: 'fetchRows'; readonly payload: FetchRowsRequest }
  | { readonly type: 'getCellValue'; readonly tableName: string; readonly columnName: string; readonly rowId: RowIdentifier }
  | { readonly type: 'exportCellValue'; readonly tableName: string; readonly columnName: string; readonly rowId: RowIdentifier }
  | { readonly type: 'lookupForeignKey'; readonly payload: RelatedRecordRequest }
  | { readonly type: 'analyzeDeleteImpact'; readonly tableName: string; readonly rowIds: readonly RowIdentifier[] }
  | { readonly type: 'applyChanges'; readonly operations: readonly StagedOperation[] }
  | { readonly type: 'executeQuery'; readonly sql: string; readonly maxRows?: number; readonly offset?: number }
  | { readonly type: 'explainQuery'; readonly sql: string }
  | { readonly type: 'cancelQuery' }
  | { readonly type: 'setForeignKeys'; readonly enabled: boolean }
  | { readonly type: 'setReadOnly'; readonly readonly: boolean }
  | { readonly type: 'exportData'; readonly format: 'csv' | 'json'; readonly columns: readonly string[]; readonly rows: readonly (readonly CellValue[])[]; readonly defaultName: string }
  | { readonly type: 'exportTable'; readonly tableName: string; readonly format: 'csv' | 'json'; readonly sort?: SortSpec | null }
  | { readonly type: 'notifyDirtyState'; readonly hasPendingChanges: boolean; readonly pendingCount: number };

export interface WebviewEnvelopeRequest {
  readonly requestId: string;
  readonly request: WebviewRequest;
}

export interface WebviewEnvelopeResponse {
  readonly type: 'response';
  readonly requestId: string;
  readonly ok: boolean;
  readonly data?: unknown;
  readonly error?: SqlightErrorPayload;
}

/**
 * Push events sent from the Extension Host to the Webview.
 */
export type ExtensionPushEvent =
  | {
      readonly type: 'init';
      readonly fileName: string;
      readonly filePath: string;
      readonly locked: boolean;
      readonly readonly: boolean;
      readonly workspaceTrusted: boolean;
      readonly hasSavedPassphrase: boolean;
      readonly schema: DatabaseSchema | null;
      readonly settings: ExtensionSettings;
      readonly initialTab?: WebviewTab;
      readonly initialTable?: string | null;
    }
  | {
      readonly type: 'locked';
      readonly reason?: string;
    }
  | {
      readonly type: 'trustChanged';
      readonly workspaceTrusted: boolean;
      readonly readonly: boolean;
    }
  | {
      readonly type: 'schemaUpdated';
      readonly schema: DatabaseSchema;
    }
  | {
      readonly type: 'navigate';
      readonly tab: WebviewTab;
      readonly tableName?: string;
    }
  | {
      readonly type: 'commitRequested';
    }
  | {
      readonly type: 'revertRequested';
    }
  | {
      readonly type: 'themeChanged';
      readonly kind: 'light' | 'dark' | 'high-contrast' | 'high-contrast-light';
    };

export type HostToWebviewMessage = WebviewEnvelopeResponse | ExtensionPushEvent;

/**
 * Internal RPC messages between Extension Host (`DbClient`) and the isolated database child process (`dbWorker`).
 */
export type WorkerRequest =
  | { readonly type: 'open'; readonly filePath: string; readonly cacheSizeMB: number; readonly foreignKeysEnabled: boolean; readonly readonly?: boolean; readonly encryption?: DatabaseEncryptionConfig }
  | { readonly type: 'getSchema' }
  | { readonly type: 'getTableCount'; readonly tableName: string }
  | { readonly type: 'fetchRows'; readonly payload: FetchRowsRequest }
  | { readonly type: 'getCellValue'; readonly tableName: string; readonly columnName: string; readonly rowId: RowIdentifier }
  | { readonly type: 'exportCellValue'; readonly tableName: string; readonly columnName: string; readonly rowId: RowIdentifier; readonly destPath: string }
  | { readonly type: 'lookupForeignKey'; readonly payload: RelatedRecordRequest }
  | { readonly type: 'analyzeDeleteImpact'; readonly tableName: string; readonly rowIds: readonly RowIdentifier[] }
  | { readonly type: 'applyChanges'; readonly operations: readonly StagedOperation[] }
  | { readonly type: 'executeQuery'; readonly sql: string; readonly maxRows: number; readonly offset: number }
  | { readonly type: 'explainQuery'; readonly sql: string }
  | { readonly type: 'setForeignKeys'; readonly enabled: boolean }
  | { readonly type: 'backupTo'; readonly destPath: string }
  | { readonly type: 'exportTable'; readonly tableName: string; readonly destPath: string; readonly format: 'csv' | 'json'; readonly sort?: SortSpec | null; readonly neutralizeFormulas?: boolean }
  | { readonly type: 'close' };

export interface WorkerEnvelopeRequest {
  readonly id: string;
  readonly request: WorkerRequest;
}

export interface WorkerEnvelopeResponse {
  readonly id: string;
  readonly ok: boolean;
  readonly data?: unknown;
  readonly error?: SqlightErrorPayload;
}

export type WorkerResponseMap = {
  open: DatabaseSchema;
  getSchema: DatabaseSchema;
  getTableCount: { tableName: string; count: number };
  fetchRows: FetchRowsResponse;
  getCellValue: CellValue;
  exportCellValue: { destPath: string; byteLength: number };
  lookupForeignKey: RelatedRecordResult;
  analyzeDeleteImpact: DeleteImpactAnalysis;
  applyChanges: { applied: number; schema: DatabaseSchema };
  executeQuery: QueryResult;
  explainQuery: QueryResult;
  setForeignKeys: { enabled: boolean };
  backupTo: { destPath: string };
  exportTable: { tableName: string; destPath: string; rowCount: number };
  close: { closed: boolean };
};
