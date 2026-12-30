// SPDX-License-Identifier: AGPL-3.0-or-later
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { webviewBridge, WebviewRpcError } from './api/vscodeApi';
import { CellInspectorModal } from './components/CellInspectorModal';
import { DataGrid, parseColumnFilterInput } from './components/DataGrid';
import { DeleteImpactModal } from './components/DeleteImpactModal';
import { ErDiagram } from './components/ErDiagram';
import { type FkBreadcrumbEntry, FkPeekDrawer } from './components/FkPeekDrawer';
import { MaterialSymbolIcon } from './components/icons/MaterialKeyIcon';
import { InsertRowModal } from './components/InsertRowModal';
import { LiveAnnouncer } from './components/LiveAnnouncer';
import { SchemaView } from './components/SchemaView';
import { SqlConsole } from './components/SqlConsole';
import { StageBar } from './components/StageBar';
import { TableSidebar } from './components/TableSidebar';
import { UnlockDialog } from './components/UnlockDialog';
import { cellValueToInput, quoteIdent, serializeRowIdentifier } from '../shared/sqlIdentifiers';
import type { ExtensionPushEvent } from '../shared/protocol';
import type {
  CellInputValue,
  CellValue,
  ColumnSchema,
  DatabaseEncryptionConfig,
  DatabaseSchema,
  DeleteImpactAnalysis,
  ExtensionSettings,
  FetchRowsResponse,
  FilterSpec,
  ForeignKeyRef,
  QueryResult,
  RelatedRecordResult,
  RowIdentifier,
  SortSpec,
  StagedOperation,
  TableRow,
  TableSchema,
  WebviewTab,
} from '../shared/types';

/**
 * Extracts non-truncated scalar column values from a loaded row for optimistic concurrency checks.
 * Skips truncated TEXT and BLOB previews so WHERE guards match exact database values.
 */
function extractExpectedRowValues(
  table: TableSchema | null,
  row: TableRow | undefined
): Record<string, CellInputValue> | undefined {
  if (!table || !row) {
    return undefined;
  }
  const expected: Record<string, CellInputValue> = Object.create(null);
  let count = 0;
  for (let i = 0; i < table.columns.length; i++) {
    const col = table.columns[i];
    if (col.isGenerated) {
      continue;
    }
    const cell = row.cells[i];
    if (!cell) {
      continue;
    }
    if (cell.kind === 'blob') {
      continue;
    }
    if (cell.kind === 'text' && cell.truncated) {
      continue;
    }
    expected[col.name] = cellValueToInput(cell);
    count++;
  }
  return count > 0 ? expected : undefined;
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  if (bytes < 1024 * 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export const App: React.FC = () => {
  const [initialized, setInitialized] = useState(false);
  const [fileName, setFileName] = useState('');
  const [locked, setLocked] = useState(false);
  const [readonlyMode, setReadonlyMode] = useState(false);
  const [workspaceTrusted, setWorkspaceTrusted] = useState(true);
  const [hasSavedPassphrase, setHasSavedPassphrase] = useState(false);
  const [unlockBusy, setUnlockBusy] = useState(false);
  const [unlockError, setUnlockError] = useState<string | null>(null);

  const [schema, setSchema] = useState<DatabaseSchema | null>(null);
  const [settings, setSettings] = useState<ExtensionSettings>({
    defaultPageSize: 100,
    maxQueryRows: 1000,
    enableForeignKeysByDefault: true,
    autoCommitByDefault: false,
    cacheSizeMB: 64,
    csvNeutralizeFormulas: true,
  });

  const [activeTab, setActiveTab] = useState<WebviewTab>('data');
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [selectedTableName, setSelectedTableName] = useState<string | null>(null);

  // Table browsing state
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize] = useState(100);
  const [sort, setSort] = useState<SortSpec | null>(null);
  const [columnFilters, setColumnFilters] = useState<Readonly<Record<string, string>>>({});
  const [rowsData, setRowsData] = useState<FetchRowsResponse | null>(null);
  const [rowsLoading, setRowsLoading] = useState(false);
  const [rowsError, setRowsError] = useState<string | null>(null);
  const [exactRowCount, setExactRowCount] = useState<number | null>(null);
  const [countingRows, setCountingRows] = useState(false);

  // CRUD & staging state
  const [autoCommit, setAutoCommit] = useState(false);
  const [stagedOps, setStagedOps] = useState<StagedOperation[]>([]);
  const [committing, setCommitting] = useState(false);
  const [showInsertModal, setShowInsertModal] = useState(false);
  const [pendingDeleteImpact, setPendingDeleteImpact] = useState<{
    rowIds: readonly RowIdentifier[];
    expectedByRowKey: Map<string, Record<string, CellInputValue>>;
    analysis: DeleteImpactAnalysis;
  } | null>(null);

  // Full cell inspector state
  const [inspectedCell, setInspectedCell] = useState<{
    rowId: RowIdentifier;
    column: ColumnSchema;
    sourceRow?: TableRow;
    value: CellValue | null;
    loading: boolean;
    exporting?: boolean;
  } | null>(null);

  // Foreign key peek drawer state
  const [fkStack, setFkStack] = useState<FkBreadcrumbEntry[]>([]);
  const [fkLoading, setFkLoading] = useState(false);
  const [fkError, setFkError] = useState<string | null>(null);

  // SQL Console state
  const [queryRunning, setQueryRunning] = useState(false);
  const [queryResult, setQueryResult] = useState<QueryResult | null>(null);
  const [queryError, setQueryError] = useState<string | null>(null);
  const [queryHistory, setQueryHistory] = useState<string[]>([]);

  // Screen reader live announcer
  const [politeNotice, setPoliteNotice] = useState('');
  const [assertiveNotice, setAssertiveNotice] = useState('');

  const stagedOpsRef = useRef<StagedOperation[]>([]);
  stagedOpsRef.current = stagedOps;
  const fetchSeqRef = useRef(0);
  const commitRef = useRef<(opsToCommit?: readonly StagedOperation[]) => Promise<void>>(
    async () => {}
  );

  const selectedTable = useMemo(() => {
    if (!schema || !selectedTableName) {
      return null;
    }
    return (
      schema.tables.find((t) => t.name === selectedTableName) ??
      schema.views.find((v) => v.name === selectedTableName) ??
      null
    );
  }, [schema, selectedTableName]);

  const activeFilters = useMemo(() => {
    const list: FilterSpec[] = [];
    for (const [col, raw] of Object.entries(columnFilters)) {
      const parsed = parseColumnFilterInput(col, raw);
      if (parsed) {
        list.push(parsed);
      }
    }
    return list;
  }, [columnFilters]);

  const loadTableRows = useCallback(
    async (
      tableName: string,
      targetPage: number,
      targetPageSize: number,
      targetSort: SortSpec | null,
      targetFilters: readonly FilterSpec[]
    ) => {
      const requestSeq = ++fetchSeqRef.current;
      setRowsLoading(true);
      setRowsError(null);
      try {
        const res = await webviewBridge.request<FetchRowsResponse>({
          type: 'fetchRows',
          payload: {
            tableName,
            page: targetPage,
            pageSize: targetPageSize,
            sort: targetSort,
            filters: targetFilters,
          },
        });
        if (requestSeq !== fetchSeqRef.current) {
          return;
        }
        setRowsData(res);
        setPoliteNotice(`Loaded ${res.rows.length} rows from ${tableName} in ${res.durationMs} ms.`);
      } catch (err) {
        if (requestSeq !== fetchSeqRef.current) {
          return;
        }
        const msg = err instanceof Error ? err.message : String(err);
        setRowsError(msg);
        setAssertiveNotice(`Failed to load records: ${msg}`);
      } finally {
        if (requestSeq === fetchSeqRef.current) {
          setRowsLoading(false);
        }
      }
    },
    []
  );

  // Fetch rows whenever table/page/sort/filter changes
  useEffect(() => {
    if (!schema || locked || !selectedTableName || activeTab !== 'data') {
      return;
    }
    void loadTableRows(selectedTableName, page, pageSize, sort, activeFilters);
  }, [schema, locked, selectedTableName, page, pageSize, sort, activeFilters, activeTab, loadTableRows]);

  // Notify VS Code dirty state whenever staged ops change
  useEffect(() => {
    if (!initialized || locked) {
      return;
    }
    void webviewBridge.request({
      type: 'notifyDirtyState',
      hasPendingChanges: stagedOps.length > 0,
      pendingCount: stagedOps.length,
    });
  }, [stagedOps.length, initialized, locked]);

  const commitStagedOperations = useCallback(
    async (opsToCommit?: readonly StagedOperation[]) => {
      const ops = opsToCommit ?? stagedOpsRef.current;
      if (ops.length === 0) {
        return;
      }
      setCommitting(true);
      setRowsError(null);
      try {
        const res = await webviewBridge.request<{ applied: number; schema: DatabaseSchema }>({
          type: 'applyChanges',
          operations: ops,
        });
        setSchema(res.schema);
        if (!opsToCommit) {
          setStagedOps([]);
        }
        setExactRowCount(null);
        setPoliteNotice(`Committed ${res.applied} database change(s) successfully.`);
        if (selectedTableName) {
          await loadTableRows(selectedTableName, page, pageSize, sort, activeFilters);
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setRowsError(msg);
        setAssertiveNotice(`Commit failed: ${msg}`);
      } finally {
        setCommitting(false);
      }
    },
    [selectedTableName, page, pageSize, sort, activeFilters, loadTableRows]
  );

  commitRef.current = commitStagedOperations;

  // Subscribe to Extension Host push events once on mount
  useEffect(() => {
    const unsub = webviewBridge.subscribe((event: ExtensionPushEvent) => {
      switch (event.type) {
        case 'init': {
          setFileName(event.fileName);
          setLocked(event.locked);
          setReadonlyMode(event.readonly || Boolean(event.schema?.readonly));
          setWorkspaceTrusted(event.workspaceTrusted);
          setHasSavedPassphrase(event.hasSavedPassphrase);
          setSettings(event.settings);
          setPageSize(event.settings.defaultPageSize);
          setAutoCommit(event.readonly ? false : event.settings.autoCommitByDefault);
          setSchema(event.schema);
          if (event.initialTab) {
            setActiveTab(event.initialTab);
          }
          const defaultTable =
            event.initialTable ??
            event.schema?.tables.find((t) => !t.isSystem)?.name ??
            event.schema?.views[0]?.name ??
            null;
          setSelectedTableName(defaultTable);
          setRowsData(null);
          setInitialized(true);
          break;
        }
        case 'schemaUpdated': {
          setSchema(event.schema);
          setReadonlyMode(event.schema.readonly);
          break;
        }
        case 'locked': {
          setLocked(true);
          setSchema(null);
          setStagedOps([]);
          setUnlockError(event.reason ?? null);
          setAssertiveNotice(event.reason ?? 'Database has been locked.');
          break;
        }
        case 'trustChanged': {
          setWorkspaceTrusted(event.workspaceTrusted);
          setReadonlyMode(event.readonly);
          break;
        }
        case 'navigate': {
          setActiveTab(event.tab);
          if (event.tableName) {
            setSelectedTableName(event.tableName);
            setRowsData(null);
            setPage(0);
            setSort(null);
            setColumnFilters({});
            setExactRowCount(null);
          }
          break;
        }
        case 'commitRequested': {
          void commitRef.current();
          break;
        }
        case 'revertRequested': {
          setStagedOps([]);
          setPoliteNotice('Discarded all staged changes.');
          break;
        }
        case 'themeChanged':
          break;
      }
    });

    void webviewBridge.request({ type: 'ready' });
    return unsub;
  }, []);

  const handleUnlock = async (config: DatabaseEncryptionConfig, rememberInKeychain: boolean) => {
    setUnlockBusy(true);
    setUnlockError(null);
    try {
      const res = await webviewBridge.request<{
        schema: DatabaseSchema;
        hasSavedPassphrase: boolean;
      }>({
        type: 'unlock',
        config,
        rememberInKeychain,
      });
      setSchema(res.schema);
      setReadonlyMode(res.schema.readonly);
      setHasSavedPassphrase(res.hasSavedPassphrase);
      setLocked(false);
      const firstTable =
        res.schema.tables.find((t) => !t.isSystem)?.name ?? res.schema.views[0]?.name ?? null;
      setSelectedTableName(firstTable);
      setPoliteNotice(`Unlocked encrypted database ${res.schema.fileName}.`);
    } catch (err) {
      const msg = err instanceof WebviewRpcError ? err.message : String(err);
      setUnlockError(msg);
      setAssertiveNotice(msg);
    } finally {
      setUnlockBusy(false);
    }
  };

  const handleForgetPassphrase = async () => {
    await webviewBridge.request({ type: 'forgetPassphrase' });
    setHasSavedPassphrase(false);
    setPoliteNotice('Removed saved passphrase from OS Keychain.');
  };

  const handleSelectTable = (tableName: string) => {
    if (tableName !== selectedTableName) {
      setSelectedTableName(tableName);
      setRowsData(null);
      setRowsError(null);
      setPage(0);
      setSort(null);
      setColumnFilters({});
      setExactRowCount(null);
    }
    if (activeTab === 'relationships' || activeTab === 'sql') {
      setActiveTab('data');
    }
  };

  const handleRefreshSchema = async () => {
    try {
      const refreshed = await webviewBridge.request<DatabaseSchema>({ type: 'getSchema' });
      setSchema(refreshed);
      setPoliteNotice('Schema refreshed.');
    } catch (err) {
      setAssertiveNotice(err instanceof Error ? err.message : String(err));
    }
  };

  const handleRequestExactCount = async () => {
    if (!selectedTableName) {
      return;
    }
    setCountingRows(true);
    try {
      const res = await webviewBridge.request<{ tableName: string; count: number }>({
        type: 'getTableCount',
        tableName: selectedTableName,
      });
      setExactRowCount(res.count);
      setPoliteNotice(`${res.tableName} has ${res.count.toLocaleString()} exact rows.`);
    } catch (err) {
      setAssertiveNotice(err instanceof Error ? err.message : String(err));
    } finally {
      setCountingRows(false);
    }
  };

  const handleStageUpdate = (
    rowId: RowIdentifier,
    columnName: string,
    value: CellInputValue,
    sourceRow?: TableRow
  ) => {
    if (!selectedTableName || readonlyMode) {
      return;
    }
    const expectedValues = extractExpectedRowValues(selectedTable, sourceRow);
    const newOp: StagedOperation = {
      id: `upd-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      kind: 'update',
      tableName: selectedTableName,
      rowId,
      changes: { [columnName]: value },
      expectedValues,
    };

    if (autoCommit) {
      void commitStagedOperations([newOp]);
      return;
    }

    const targetKey = serializeRowIdentifier(rowId);
    setStagedOps((prev) => {
      const existingIdx = prev.findIndex(
        (op) =>
          op.kind === 'update' &&
          op.tableName === selectedTableName &&
          serializeRowIdentifier(op.rowId) === targetKey
      );
      if (existingIdx >= 0) {
        const existing = prev[existingIdx];
        if (existing.kind === 'update') {
          const merged: StagedOperation = {
            ...existing,
            changes: { ...existing.changes, [columnName]: value },
          };
          const copy = [...prev];
          copy[existingIdx] = merged;
          return copy;
        }
      }
      return [...prev, newOp];
    });
    setPoliteNotice(`Staged update to ${columnName}.`);
  };

  const handleStageInsert = (values: Record<string, CellInputValue>) => {
    if (!selectedTableName || readonlyMode) {
      return;
    }
    const op: StagedOperation = {
      id: `ins-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      kind: 'insert',
      tableName: selectedTableName,
      values,
    };
    setShowInsertModal(false);
    if (autoCommit) {
      void commitStagedOperations([op]);
      return;
    }
    setStagedOps((prev) => [...prev, op]);
    setPoliteNotice(`Staged new record insert for ${selectedTableName}.`);
  };

  const stageOrCommitDeleteOps = useCallback(
    (ops: readonly StagedOperation[], notice: string) => {
      if (ops.length === 0 || readonlyMode) {
        return;
      }
      if (autoCommit) {
        void commitStagedOperations(ops);
        return;
      }
      setStagedOps((prev) => [...prev, ...ops]);
      setPoliteNotice(notice);
    },
    [autoCommit, commitStagedOperations, readonlyMode]
  );

  const handleStageDeletes = async (
    rowIds: readonly RowIdentifier[],
    sourceRows?: readonly TableRow[]
  ) => {
    if (!selectedTableName || rowIds.length === 0 || readonlyMode) {
      return;
    }
    const expectedByRowKey = new Map<string, Record<string, CellInputValue>>();
    if (sourceRows) {
      for (const row of sourceRows) {
        if (!row.rowId) {
          continue;
        }
        const expected = extractExpectedRowValues(selectedTable, row);
        if (expected) {
          expectedByRowKey.set(serializeRowIdentifier(row.rowId), expected);
        }
      }
    }
    try {
      const analysis = await webviewBridge.request<DeleteImpactAnalysis>({
        type: 'analyzeDeleteImpact',
        tableName: selectedTableName,
        rowIds,
      });

      if (analysis.groups.length > 0) {
        setPendingDeleteImpact({ rowIds, expectedByRowKey, analysis });
        setPoliteNotice(
          `Found associated records in ${analysis.groups.length} referencing table(s). Confirm how to proceed.`
        );
        return;
      }

      const directOps: StagedOperation[] = rowIds.map((rowId, i) => ({
        id: `del-${Date.now()}-${i}`,
        kind: 'delete',
        tableName: selectedTableName,
        rowId,
        expectedValues: expectedByRowKey.get(serializeRowIdentifier(rowId)),
      }));
      stageOrCommitDeleteOps(directOps, `Staged deletion of ${rowIds.length} record(s).`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setRowsError(msg);
      setAssertiveNotice(`Could not inspect foreign key references: ${msg}`);
    }
  };

  const handleInspectCell = async (
    rowId: RowIdentifier,
    column: ColumnSchema,
    sourceRow?: TableRow
  ) => {
    if (!selectedTableName) {
      return;
    }
    setInspectedCell({ rowId, column, sourceRow, value: null, loading: true });
    try {
      const fullVal = await webviewBridge.request<CellValue>({
        type: 'getCellValue',
        tableName: selectedTableName,
        columnName: column.name,
        rowId,
      });
      setInspectedCell({ rowId, column, sourceRow, value: fullVal, loading: false });
    } catch (err) {
      setInspectedCell(null);
      setAssertiveNotice(err instanceof Error ? err.message : String(err));
    }
  };

  const handleExportInspectedCell = async () => {
    if (!selectedTableName || !inspectedCell) {
      return;
    }
    setInspectedCell((prev) => (prev ? { ...prev, exporting: true } : null));
    try {
      const res = await webviewBridge.request<{ exported: boolean; byteLength: number }>({
        type: 'exportCellValue',
        tableName: selectedTableName,
        columnName: inspectedCell.column.name,
        rowId: inspectedCell.rowId,
      });
      if (res.exported) {
        setPoliteNotice(`Saved ${res.byteLength.toLocaleString()} bytes from ${inspectedCell.column.name}.`);
      }
    } catch (err) {
      setAssertiveNotice(err instanceof Error ? err.message : String(err));
    } finally {
      setInspectedCell((prev) => (prev ? { ...prev, exporting: false } : null));
    }
  };

  const handleToggleReadOnly = async () => {
    const nextReadonly = !readonlyMode;
    try {
      const res = await webviewBridge.request<{
        readonly: boolean;
        locked: boolean;
        schema: DatabaseSchema | null;
      }>({
        type: 'setReadOnly',
        readonly: nextReadonly,
      });
      setReadonlyMode(res.readonly);
      if (res.readonly) {
        setAutoCommit(false);
        setStagedOps([]);
      }
      if (res.schema) {
        setSchema(res.schema);
      }
      setPoliteNotice(`Switched database to ${res.readonly ? 'Read-Only' : 'Read-Write'} mode.`);
    } catch (err) {
      setAssertiveNotice(err instanceof Error ? err.message : String(err));
    }
  };

  const resolveFkCriteria = (
    sourceTable: { columns: readonly ColumnSchema[]; foreignKeys: readonly ForeignKeyRef[] },
    fk: ForeignKeyRef,
    row: TableRow
  ): Record<string, CellInputValue> => {
    // Include all columns sharing the same FK constraint ID for composite foreign keys
    const group = sourceTable.foreignKeys
      .filter((f) => f.id === fk.id)
      .sort((a, b) => a.seq - b.seq);
    const criteria: Record<string, CellInputValue> = {};
    for (const ref of group) {
      const colIdx = sourceTable.columns.findIndex((c) => c.name === ref.fromColumn);
      if (colIdx >= 0) {
        criteria[ref.toColumn] = cellValueToInput(row.cells[colIdx]);
      }
    }
    return criteria;
  };

  const handleFollowForeignKey = async (
    fk: ForeignKeyRef,
    row: TableRow,
    resetStack: boolean,
    sourceTableOverride?: { columns: readonly ColumnSchema[]; foreignKeys: readonly ForeignKeyRef[] }
  ) => {
    const source = sourceTableOverride ?? selectedTable;
    if (!source) {
      return;
    }
    const criteria = resolveFkCriteria(source, fk, row);
    setFkLoading(true);
    setFkError(null);
    if (resetStack) {
      setFkStack([]);
    }
    try {
      const result = await webviewBridge.request<RelatedRecordResult>({
        type: 'lookupForeignKey',
        payload: { toTable: fk.toTable, criteria },
      });
      const firstVal = Object.values(criteria)[0];
      const displayVal =
        !firstVal || firstVal.kind === 'null'
          ? 'NULL'
          : firstVal.kind === 'blob'
          ? firstVal.hex.slice(0, 12)
          : String(firstVal.value);
      const entry: FkBreadcrumbEntry = {
        label: `${fk.toTable}(${displayVal})`,
        result,
      };
      setFkStack((prev) => (resetStack ? [entry] : [...prev, entry]));
      setPoliteNotice(`Opened related record in ${fk.toTable}.`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setFkError(msg);
      setAssertiveNotice(`Foreign key lookup failed: ${msg}`);
    } finally {
      setFkLoading(false);
    }
  };

  const handleToggleForeignKeys = async (enabled: boolean) => {
    try {
      await webviewBridge.request({ type: 'setForeignKeys', enabled });
      setPoliteNotice(`Foreign key enforcement ${enabled ? 'enabled' : 'disabled'}.`);
    } catch (err) {
      setAssertiveNotice(err instanceof Error ? err.message : String(err));
    }
  };

  const handleRunSql = async (sqlText: string) => {
    const trimmed = sqlText.trim();
    if (!trimmed) {
      return;
    }
    setQueryRunning(true);
    setQueryError(null);
    setQueryHistory((prev) => [trimmed, ...prev.filter((q) => q !== trimmed)].slice(0, 25));
    try {
      const res = await webviewBridge.request<QueryResult>({
        type: 'executeQuery',
        sql: trimmed,
        maxRows: settings.maxQueryRows,
        offset: 0,
      });
      setQueryResult(res);
      setPoliteNotice(
        res.columns.length > 0
          ? `Query returned ${res.rows.length} rows in ${res.durationMs} ms.`
          : `Query affected ${res.rowsAffected} rows in ${res.durationMs} ms.`
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setQueryError(msg);
      setAssertiveNotice(`Query error: ${msg}`);
    } finally {
      setQueryRunning(false);
    }
  };

  const handleExplainSql = async (sqlText: string) => {
    const trimmed = sqlText.trim();
    if (!trimmed) {
      return;
    }
    setQueryRunning(true);
    setQueryError(null);
    try {
      const res = await webviewBridge.request<QueryResult>({
        type: 'explainQuery',
        sql: trimmed,
      });
      setQueryResult(res);
      setPoliteNotice('Loaded EXPLAIN QUERY PLAN.');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setQueryError(msg);
      setAssertiveNotice(msg);
    } finally {
      setQueryRunning(false);
    }
  };

  const handleCancelSql = async () => {
    await webviewBridge.request({ type: 'cancelQuery' });
    setQueryRunning(false);
    setPoliteNotice('Cancelled running query.');
  };

  const defaultConsoleSql = useMemo(() => {
    if (selectedTableName) {
      return `SELECT *\nFROM ${quoteIdent(selectedTableName)}\nLIMIT 100;`;
    }
    return 'SELECT name, type\nFROM sqlite_master\nORDER BY type, name;';
  }, [selectedTableName]);

  if (!initialized) {
    return (
      <div className="sq-empty" role="status">
        Opening SQLite database…
      </div>
    );
  }

  if (locked || !schema) {
    return (
      <>
        <LiveAnnouncer politeMessage={politeNotice} assertiveMessage={assertiveNotice} />
        <UnlockDialog
          fileName={fileName}
          error={unlockError}
          busy={unlockBusy}
          onUnlock={handleUnlock}
        />
      </>
    );
  }

  return (
    <div className="sq-shell">
      <a href="#sq-main-content" className="skip-link">
        Skip to main content
      </a>
      <LiveAnnouncer politeMessage={politeNotice} assertiveMessage={assertiveNotice} />

      {/* Top Header & Tab Bar */}
      <header className="sq-topbar">
        <div className="sq-topbar-left">
          <button
            type="button"
            className="sq-btn ghost"
            aria-label={sidebarOpen ? 'Hide table sidebar' : 'Show table sidebar'}
            aria-expanded={sidebarOpen}
            onClick={() => setSidebarOpen((v) => !v)}
          >
            ☰
          </button>
          <MaterialSymbolIcon name={schema.isEncrypted ? 'lock' : 'database'} size={16} />
          <span className="sq-db-title" title={schema.filePath}>
            {schema.fileName}
          </span>
          <span className="sq-badge">{formatFileSize(schema.fileSizeBytes)}</span>
          <span className="sq-badge">SQLite {schema.sqliteVersion}</span>
          {schema.isEncrypted ? (
            <span className="sq-badge">Encrypted ({schema.cipherUsed ?? 'unlocked'})</span>
          ) : null}
          {!workspaceTrusted ? (
            <span
              className="sq-badge"
              title="Untrusted workspace (Restricted Mode): database is open Read-Only"
            >
              Restricted · Read-Only
            </span>
          ) : (
            <button
              type="button"
              className="sq-btn ghost"
              onClick={() => void handleToggleReadOnly()}
              aria-pressed={readonlyMode}
              title={
                readonlyMode
                  ? 'Database is open Read-Only. Click to switch to Read-Write.'
                  : 'Click to open database in Read-Only mode'
              }
            >
              {readonlyMode ? 'Read-Only' : 'Read-Write'}
            </button>
          )}
          {hasSavedPassphrase ? (
            <button
              type="button"
              className="sq-btn ghost"
              onClick={handleForgetPassphrase}
              title="Remove saved encryption passphrase from OS Keychain"
            >
              Forget Key
            </button>
          ) : null}
        </div>

        <nav className="sq-tabs" role="tablist" aria-label="Database views">
          {(
            [
              { id: 'data', label: 'Data' },
              { id: 'schema', label: 'Schema' },
              { id: 'relationships', label: 'Relationships' },
              { id: 'sql', label: 'SQL Query' },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              className="sq-tab"
              aria-selected={activeTab === tab.id}
              onClick={() => setActiveTab(tab.id)}
            >
              {tab.label}
            </button>
          ))}
        </nav>
      </header>

      {/* Main Split Workspace */}
      <div className="sq-workspace">
        {sidebarOpen ? (
          <TableSidebar
            schema={schema}
            selectedTable={selectedTableName}
            onSelectTable={handleSelectTable}
            onRefreshSchema={handleRefreshSchema}
          />
        ) : null}

        <main id="sq-main-content" className="sq-main" role="tabpanel">
          {activeTab === 'data' ? (
            selectedTable ? (
              <DataGrid
                table={selectedTable}
                data={rowsData}
                loading={rowsLoading}
                error={rowsError}
                readOnly={readonlyMode}
                page={page}
                pageSize={pageSize}
                exactRowCount={exactRowCount}
                countingRows={countingRows}
                sort={sort}
                columnFilters={columnFilters}
                stagedOps={stagedOps}
                autoCommit={autoCommit}
                foreignKeysEnabled={schema.foreignKeysEnabled}
                onPageChange={setPage}
                onPageSizeChange={(sz) => {
                  setPageSize(sz);
                  setPage(0);
                }}
                onSortChange={(nextSort) => {
                  setSort(nextSort);
                  setPage(0);
                }}
                onColumnFiltersChange={(nextFilters) => {
                  setColumnFilters(nextFilters);
                  setPage(0);
                  setExactRowCount(null);
                }}
                onRequestExactCount={handleRequestExactCount}
                onRefresh={() => {
                  if (selectedTableName) {
                    void loadTableRows(selectedTableName, page, pageSize, sort, activeFilters);
                  }
                }}
                onOpenInsertModal={() => setShowInsertModal(true)}
                onStageUpdate={handleStageUpdate}
                onStageDeletes={(rowIds, sourceRows) => void handleStageDeletes(rowIds, sourceRows)}
                onFollowForeignKey={(fk, row) => void handleFollowForeignKey(fk, row, true)}
                onInspectCell={(rowId, col, sourceRow) => void handleInspectCell(rowId, col, sourceRow)}
                onToggleAutoCommit={setAutoCommit}
                onToggleForeignKeys={(enabled) => void handleToggleForeignKeys(enabled)}
                onExport={(format) => {
                  void webviewBridge
                    .request<{ exported: boolean; rowCount: number }>({
                      type: 'exportTable',
                      tableName: selectedTable.name,
                      format,
                      sort,
                    })
                    .then((res) => {
                      if (res.exported) {
                        setPoliteNotice(
                          `Exported ${res.rowCount.toLocaleString()} rows from ${selectedTable.name} as ${format.toUpperCase()}.`
                        );
                      }
                    })
                    .catch((err) => {
                      setAssertiveNotice(err instanceof Error ? err.message : String(err));
                    });
                }}
              />
            ) : (
              <div className="sq-empty">
                <strong>No table selected</strong>
                <span style={{ fontSize: 12 }}>
                  Select a table from the sidebar or switch to the SQL Query tab to create one.
                </span>
              </div>
            )
          ) : null}

          {activeTab === 'schema' ? (
            selectedTable ? (
              <SchemaView table={selectedTable} onNavigateTable={handleSelectTable} />
            ) : (
              <div className="sq-empty">Select a table from the sidebar to inspect its schema.</div>
            )
          ) : null}

          {activeTab === 'relationships' ? (
            <ErDiagram schema={schema} onOpenTable={handleSelectTable} />
          ) : null}

          {activeTab === 'sql' ? (
            <SqlConsole
              schema={schema}
              initialSql={defaultConsoleSql}
              running={queryRunning}
              result={queryResult}
              error={queryError}
              historyItems={queryHistory}
              onRunQuery={(q) => void handleRunSql(q)}
              onExplainQuery={(q) => void handleExplainSql(q)}
              onCancelQuery={() => void handleCancelSql()}
              onExportResult={(format) => {
                if (!queryResult) {
                  return;
                }
                void webviewBridge.request({
                  type: 'exportData',
                  format,
                  columns: queryResult.columns,
                  rows: queryResult.rows,
                  defaultName: `${schema.fileName.replace(/\.[^.]+$/, '')}-query`,
                });
              }}
            />
          ) : null}

          {/* Staged Changes Sticky Bar */}
          <StageBar
            operations={stagedOps}
            committing={committing}
            onCommit={() => void commitStagedOperations()}
            onDiscard={() => {
              setStagedOps([]);
              setPoliteNotice('Discarded pending edits.');
            }}
          />
        </main>
      </div>

      {/* Delete Impact / Associated Records Confirmation Modal */}
      {pendingDeleteImpact ? (
        <DeleteImpactModal
          analysis={pendingDeleteImpact.analysis}
          foreignKeysEnabled={schema.foreignKeysEnabled}
          autoCommit={autoCommit}
          onCancel={() => setPendingDeleteImpact(null)}
          onDeleteSelectedOnly={() => {
            const { rowIds, expectedByRowKey, analysis } = pendingDeleteImpact;
            setPendingDeleteImpact(null);
            const directOps: StagedOperation[] = rowIds.map((rowId, i) => ({
              id: `del-${Date.now()}-${i}`,
              kind: 'delete',
              tableName: analysis.tableName,
              rowId,
              expectedValues: expectedByRowKey.get(serializeRowIdentifier(rowId)),
            }));
            stageOrCommitDeleteOps(
              directOps,
              `Staged deletion of ${rowIds.length} record(s) from ${analysis.tableName}.`
            );
          }}
          onDeleteWithAssociated={() => {
            const { analysis } = pendingDeleteImpact;
            setPendingDeleteImpact(null);
            stageOrCommitDeleteOps(
              analysis.cascadeOperations,
              `Staged deletion of ${analysis.cascadeOperations.length.toLocaleString()} record(s) including associated rows.`
            );
          }}
        />
      ) : null}

      {/* Insert Row Modal */}
      {showInsertModal && selectedTable ? (
        <InsertRowModal
          table={selectedTable}
          onCancel={() => setShowInsertModal(false)}
          onSubmit={handleStageInsert}
        />
      ) : null}

      {/* Full Cell Value Inspector Modal */}
      {inspectedCell && selectedTable ? (
        <CellInspectorModal
          column={inspectedCell.column}
          value={inspectedCell.value}
          loading={inspectedCell.loading}
          exporting={inspectedCell.exporting}
          readOnly={readonlyMode || selectedTable.type === 'view' || inspectedCell.column.isGenerated}
          onClose={() => setInspectedCell(null)}
          onSave={(input) =>
            handleStageUpdate(
              inspectedCell.rowId,
              inspectedCell.column.name,
              input,
              inspectedCell.sourceRow
            )
          }
          onExportToFile={() => void handleExportInspectedCell()}
        />
      ) : null}

      {/* Foreign Key Related Record Drawer */}
      {fkStack.length > 0 || fkLoading ? (
        <FkPeekDrawer
          stack={fkStack}
          loading={fkLoading}
          error={fkError}
          onClose={() => {
            setFkStack([]);
            setFkError(null);
          }}
          onNavigateBreadcrumb={(idx) => setFkStack((prev) => prev.slice(0, idx + 1))}
          onFollowNestedFk={(fk, row) => {
            const currentEntry = fkStack[fkStack.length - 1];
            if (currentEntry) {
              void handleFollowForeignKey(fk, row, false, currentEntry.result.table);
            }
          }}
          onOpenInTable={(tableName, filterCol, filterVal) => {
            setFkStack([]);
            setSelectedTableName(tableName);
            setRowsData(null);
            setActiveTab('data');
            setPage(0);
            setSort(null);
            setExactRowCount(null);
            setColumnFilters({ [filterCol]: `=${filterVal}` });
          }}
        />
      ) : null}
    </div>
  );
};
