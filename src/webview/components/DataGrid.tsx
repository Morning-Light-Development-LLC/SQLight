// SPDX-License-Identifier: AGPL-3.0-or-later
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { MaterialKeyIcon } from './icons/MaterialKeyIcon';
import { cellValueToInput, serializeRowIdentifier } from '../../shared/sqlIdentifiers';
import type {
  CellInputValue,
  CellValue,
  ColumnSchema,
  FetchRowsResponse,
  FilterSpec,
  ForeignKeyRef,
  RowIdentifier,
  SortSpec,
  StagedOperation,
  TableRow,
  TableSchema,
} from '../../shared/types';

/**
 * Parses a per-column header filter string into a structured `FilterSpec`.
 * Supports:
 * - `IS NULL` / `IS NOT NULL`
 * - `=value` (exact match)
 * - `>value` / `<value` (comparison)
 * - `value` (substring contains match)
 */
export function parseColumnFilterInput(column: string, rawInput: string): FilterSpec | null {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    return null;
  }
  const upper = trimmed.toUpperCase();
  if (upper === 'IS NULL') {
    return { column, operator: 'isNull', value: '' };
  }
  if (upper === 'IS NOT NULL') {
    return { column, operator: 'isNotNull', value: '' };
  }
  if (trimmed.startsWith('=') && trimmed.length > 1) {
    return { column, operator: 'equals', value: trimmed.slice(1) };
  }
  if (trimmed.startsWith('>') && trimmed.length > 1) {
    return { column, operator: 'gt', value: trimmed.slice(1).trim() };
  }
  if (trimmed.startsWith('<') && trimmed.length > 1) {
    return { column, operator: 'lt', value: trimmed.slice(1).trim() };
  }
  return { column, operator: 'contains', value: trimmed };
}

interface DataGridProps {
  readonly table: TableSchema;
  readonly data: FetchRowsResponse | null;
  readonly loading: boolean;
  readonly error: string | null;
  readonly readOnly?: boolean;
  readonly page: number;
  readonly pageSize: number;
  readonly exactRowCount: number | null;
  readonly countingRows: boolean;
  readonly sort: SortSpec | null;
  readonly columnFilters: Readonly<Record<string, string>>;
  readonly stagedOps: readonly StagedOperation[];
  readonly autoCommit: boolean;
  readonly foreignKeysEnabled: boolean;
  readonly onPageChange: (page: number) => void;
  readonly onPageSizeChange: (pageSize: number) => void;
  readonly onSortChange: (sort: SortSpec | null) => void;
  readonly onColumnFiltersChange: (filters: Readonly<Record<string, string>>) => void;
  readonly onRequestExactCount: () => void;
  readonly onRefresh: () => void;
  readonly onOpenInsertModal: () => void;
  readonly onStageUpdate: (
    rowId: RowIdentifier,
    columnName: string,
    value: CellInputValue,
    sourceRow?: TableRow
  ) => void;
  readonly onStageDeletes: (rowIds: readonly RowIdentifier[], sourceRows?: readonly TableRow[]) => void;
  readonly onFollowForeignKey: (fk: ForeignKeyRef, row: TableRow) => void;
  readonly onInspectCell: (rowId: RowIdentifier, col: ColumnSchema, sourceRow?: TableRow) => void;
  readonly onToggleAutoCommit: (enabled: boolean) => void;
  readonly onToggleForeignKeys: (enabled: boolean) => void;
  readonly onExport: (format: 'csv' | 'json') => void;
}

interface EditingCell {
  rowKey: string;
  rowId: RowIdentifier;
  sourceRow: TableRow;
  colIndex: number;
  column: ColumnSchema;
  draft: string;
  isNull: boolean;
}

function formatCellDisplay(cell: CellValue): string {
  switch (cell.kind) {
    case 'null':
      return 'NULL';
    case 'integer':
      return cell.value;
    case 'real':
      return String(cell.value);
    case 'text':
      return cell.truncated ? `${cell.value}…` : cell.value;
    case 'blob':
      return `[BLOB ${formatBytes(cell.byteLength)}]`;
  }
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function coerceEditValue(column: ColumnSchema, draft: string, isNull: boolean): CellInputValue {
  if (isNull) {
    return { kind: 'null' };
  }
  const upperType = column.type.toUpperCase();
  if (upperType.includes('BLOB')) {
    return { kind: 'blob', hex: draft.replace(/^0x/i, '').replace(/\s+/g, '') };
  }
  if (
    (upperType.includes('INT') ||
      upperType.includes('REAL') ||
      upperType.includes('FLOA') ||
      upperType.includes('DOUB') ||
      upperType.includes('NUM')) &&
    draft.trim() !== '' &&
    !Number.isNaN(Number(draft.trim()))
  ) {
    return { kind: 'number', value: draft.trim() };
  }
  return { kind: 'text', value: draft };
}

function stagedInputToDisplayCell(input: CellInputValue): CellValue {
  switch (input.kind) {
    case 'null':
      return { kind: 'null' };
    case 'number':
      return typeof input.value === 'number' && !Number.isInteger(input.value)
        ? { kind: 'real', value: input.value }
        : { kind: 'integer', value: String(input.value) };
    case 'text':
      return { kind: 'text', value: input.value };
    case 'blob':
      return {
        kind: 'blob',
        previewHex: input.hex.toUpperCase(),
        byteLength: Math.floor(input.hex.length / 2),
      };
  }
}

/**
 * Virtualized, keyboard-navigable, WCAG 2.1 AA CRUD Data Grid.
 */
export const DataGrid: React.FC<DataGridProps> = ({
  table,
  data,
  loading,
  error,
  readOnly = false,
  page,
  pageSize,
  exactRowCount,
  countingRows,
  sort,
  columnFilters,
  stagedOps,
  autoCommit,
  foreignKeysEnabled,
  onPageChange,
  onPageSizeChange,
  onSortChange,
  onColumnFiltersChange,
  onRequestExactCount,
  onRefresh,
  onOpenInsertModal,
  onStageUpdate,
  onStageDeletes,
  onFollowForeignKey,
  onInspectCell,
  onToggleAutoCommit,
  onToggleForeignKeys,
  onExport,
}) => {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [selectedRowKeys, setSelectedRowKeys] = useState<ReadonlySet<string>>(() => new Set());
  const [editing, setEditing] = useState<EditingCell | null>(null);
  const [focusedPos, setFocusedPos] = useState<{ row: number; col: number }>({ row: 0, col: 0 });

  // Local per-column header filter drafts (debounced to keep typing fast)
  const [draftFilters, setDraftFilters] = useState<Record<string, string>>(() =>
    Object.assign(Object.create(null), columnFilters)
  );
  const debounceTimerRef = useRef<number | null>(null);

  useEffect(() => {
    setDraftFilters(Object.assign(Object.create(null), columnFilters));
  }, [columnFilters]);

  useEffect(() => {
    return () => {
      if (debounceTimerRef.current !== null) {
        window.clearTimeout(debounceTimerRef.current);
      }
    };
  }, []);

  const activeFilterCount = useMemo(
    () => Object.values(columnFilters).filter((v) => v.trim().length > 0).length,
    [columnFilters]
  );

  const commitDraftFilters = useCallback(
    (nextDrafts: Record<string, string>) => {
      if (debounceTimerRef.current !== null) {
        window.clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }
      const cleaned: Record<string, string> = Object.create(null);
      for (const [k, v] of Object.entries(nextDrafts)) {
        if (v.trim().length > 0) {
          cleaned[k] = v;
        }
      }
      onColumnFiltersChange(cleaned);
    },
    [onColumnFiltersChange]
  );

  const handleHeaderFilterChange = (colName: string, value: string) => {
    const nextDrafts: Record<string, string> = Object.assign(Object.create(null), draftFilters);
    if (!value) {
      delete nextDrafts[colName];
    } else {
      nextDrafts[colName] = value;
    }
    setDraftFilters(nextDrafts);
    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current);
    }
    debounceTimerRef.current = window.setTimeout(() => {
      commitDraftFilters(nextDrafts);
    }, 250);
  };

  const clearAllFilters = () => {
    setDraftFilters({});
    commitDraftFilters({});
  };

  // Clear row selection when changing table or page
  useEffect(() => {
    setSelectedRowKeys(new Set());
    setEditing(null);
    setFocusedPos({ row: 0, col: 0 });
  }, [table.name, page]);

  const activeData = data && data.tableName === table.name ? data : null;
  const rows = activeData?.rows ?? [];
  const columns = table.columns;
  const isReadOnlyView = readOnly || table.type === 'view';

  // Index staged operations for O(1) lookup per row/cell
  const stagedState = useMemo(() => {
    const deletedKeys = new Set<string>();
    const updatedCells = new Map<string, Map<string, CellInputValue>>();
    const pendingInserts: Array<{ id: string; values: Readonly<Record<string, CellInputValue>> }> =
      [];

    for (const op of stagedOps) {
      if (op.tableName !== table.name) {
        continue;
      }
      if (op.kind === 'delete') {
        deletedKeys.add(serializeRowIdentifier(op.rowId));
      } else if (op.kind === 'update') {
        const key = serializeRowIdentifier(op.rowId);
        const colMap = updatedCells.get(key) ?? new Map<string, CellInputValue>();
        for (const [col, val] of Object.entries(op.changes)) {
          colMap.set(col, val);
        }
        updatedCells.set(key, colMap);
      } else if (op.kind === 'insert') {
        pendingInserts.push({ id: op.id, values: op.values });
      }
    }
    return { deletedKeys, updatedCells, pendingInserts };
  }, [stagedOps, table.name]);

  const totalRenderedRows = rows.length + stagedState.pendingInserts.length;

  const rowVirtualizer = useVirtualizer({
    count: totalRenderedRows,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => 32,
    overscan: 12,
    initialRect: { width: 1200, height: 600 },
  });

  const handleSortClick = (colName: string) => {
    if (!sort || sort.column !== colName) {
      onSortChange({ column: colName, direction: 'asc' });
    } else if (sort.direction === 'asc') {
      onSortChange({ column: colName, direction: 'desc' });
    } else {
      onSortChange(null);
    }
  };

  const beginEdit = useCallback(
    (row: TableRow, colIndex: number) => {
      if (isReadOnlyView || !row.rowId) {
        return;
      }
      const column = columns[colIndex];
      if (!column || column.isGenerated) {
        return;
      }
      const rowKey = serializeRowIdentifier(row.rowId);
      if (stagedState.deletedKeys.has(rowKey)) {
        return;
      }
      const stagedVal = stagedState.updatedCells.get(rowKey)?.get(column.name);
      const effectiveCell = stagedVal ? stagedInputToDisplayCell(stagedVal) : row.cells[colIndex];
      if (effectiveCell.kind === 'text' && effectiveCell.truncated) {
        onInspectCell(row.rowId, column, row);
        return;
      }
      const inputVal = stagedVal ?? cellValueToInput(effectiveCell);
      setEditing({
        rowKey,
        rowId: row.rowId,
        sourceRow: row,
        colIndex,
        column,
        isNull: inputVal.kind === 'null',
        draft:
          inputVal.kind === 'null'
            ? ''
            : inputVal.kind === 'blob'
            ? inputVal.hex
            : String(inputVal.value),
      });
    },
    [columns, isReadOnlyView, onInspectCell, stagedState.deletedKeys, stagedState.updatedCells]
  );

  const commitInlineEdit = () => {
    if (!editing) {
      return;
    }
    const coerced = coerceEditValue(editing.column, editing.draft, editing.isNull);
    onStageUpdate(editing.rowId, editing.column.name, coerced, editing.sourceRow);
    setEditing(null);
  };

  const toggleRowSelection = (rowKey: string) => {
    setSelectedRowKeys((prev) => {
      const next = new Set(prev);
      if (next.has(rowKey)) {
        next.delete(rowKey);
      } else {
        next.add(rowKey);
      }
      return next;
    });
  };

  const handleDeleteSelected = () => {
    const toDelete: RowIdentifier[] = [];
    const sourceRows: TableRow[] = [];
    for (const row of rows) {
      if (!row.rowId) {
        continue;
      }
      const key = serializeRowIdentifier(row.rowId);
      if (selectedRowKeys.has(key)) {
        toDelete.push(row.rowId);
        sourceRows.push(row);
      }
    }
    if (toDelete.length > 0) {
      onStageDeletes(toDelete, sourceRows);
      setSelectedRowKeys(new Set());
    }
  };

  const handleCellKeyDown = (
    e: React.KeyboardEvent,
    rowIndex: number,
    colIndex: number,
    row: TableRow | null,
    col: ColumnSchema
  ) => {
    if (editing) {
      return;
    }
    if (e.key === 'ArrowRight') {
      e.preventDefault();
      setFocusedPos({ row: rowIndex, col: Math.min(columns.length - 1, colIndex + 1) });
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      setFocusedPos({ row: rowIndex, col: Math.max(0, colIndex - 1) });
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      setFocusedPos({ row: Math.min(totalRenderedRows - 1, rowIndex + 1), col: colIndex });
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setFocusedPos({ row: Math.max(0, rowIndex - 1), col: colIndex });
    } else if ((e.key === 'F2' || e.key === 'Enter') && row) {
      if ((e.altKey || e.metaKey || e.ctrlKey) && col.foreignKeys.length > 0) {
        e.preventDefault();
        onFollowForeignKey(col.foreignKeys[0], row);
      } else {
        e.preventDefault();
        beginEdit(row, colIndex);
      }
    } else if (e.key === 'F12' && row && col.foreignKeys.length > 0) {
      e.preventDefault();
      onFollowForeignKey(col.foreignKeys[0], row);
    }
  };

  const rawVirtualItems = rowVirtualizer.getVirtualItems();
  const virtualItems =
    rawVirtualItems.length > 0
      ? rawVirtualItems
      : Array.from({ length: Math.min(totalRenderedRows, 50) }, (_, index) => ({
          index,
          start: index * 32,
          end: (index + 1) * 32,
        }));
  const paddingTop = rawVirtualItems.length > 0 ? rawVirtualItems[0].start : 0;
  const paddingBottom =
    rawVirtualItems.length > 0
      ? rowVirtualizer.getTotalSize() - rawVirtualItems[rawVirtualItems.length - 1].end
      : 0;

  return (
    <section
      style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 }}
      aria-label={`Records for ${table.name}`}
    >
      {/* Top Action & Filter Toolbar */}
      <div className="sq-toolbar">
        <div className="sq-toolbar-group">
          {!isReadOnlyView ? (
            <>
              <button
                type="button"
                className="sq-btn primary"
                onClick={onOpenInsertModal}
                disabled={loading}
              >
                + Insert Row
              </button>
              <button
                type="button"
                className="sq-btn danger"
                onClick={handleDeleteSelected}
                disabled={selectedRowKeys.size === 0}
              >
                Delete ({selectedRowKeys.size})
              </button>
            </>
          ) : (
            <span className="sq-badge">
              {table.type === 'view' ? 'Read-only View' : 'Read-Only Mode'}
            </span>
          )}
          <button type="button" className="sq-btn ghost" onClick={onRefresh} disabled={loading}>
            ↻ Refresh
          </button>
          <button
            type="button"
            className="sq-btn ghost"
            onClick={() => onExport('csv')}
            disabled={loading}
            title={`Export entire ${table.name} table as CSV`}
          >
            Export CSV
          </button>
          <button
            type="button"
            className="sq-btn ghost"
            onClick={() => onExport('json')}
            disabled={loading}
            title={`Export entire ${table.name} table as JSON`}
          >
            Export JSON
          </button>
          {activeFilterCount > 0 ? (
            <button
              type="button"
              className="sq-btn ghost"
              onClick={clearAllFilters}
              title="Clear all column filters"
            >
              Clear Filters ({activeFilterCount})
            </button>
          ) : null}
        </div>

        <div className="sq-toolbar-group">
          <label className="sq-checkbox-label" title="Enforce PRAGMA foreign_keys = ON">
            <input
              type="checkbox"
              checked={foreignKeysEnabled}
              onChange={(e) => onToggleForeignKeys(e.target.checked)}
            />
            <span>FK Checks</span>
          </label>
          {!isReadOnlyView ? (
            <label
              className="sq-checkbox-label"
              title="Commit edits immediately instead of staging changes for review"
            >
              <input
                type="checkbox"
                checked={autoCommit}
                onChange={(e) => onToggleAutoCommit(e.target.checked)}
              />
              <span>Auto-Commit</span>
            </label>
          ) : null}
        </div>
      </div>

      {error ? (
        <div className="sq-alert error" role="alert">
          {error}
        </div>
      ) : null}

      {/* Virtualized Data Grid */}
      <div className="sq-grid-container" ref={scrollRef}>
        {loading && !activeData ? (
          <div className="sq-empty" role="status">
            Loading records from {table.name}…
          </div>
        ) : (
          <table
            className="sq-grid-table"
            role="grid"
            aria-label={`${table.name} records`}
            aria-rowcount={exactRowCount ?? totalRenderedRows}
            aria-colcount={columns.length + (isReadOnlyView ? 0 : 1)}
          >
            <thead className="sq-grid-thead">
              <tr role="row">
                {!isReadOnlyView ? (
                  <th
                    className="sq-grid-th"
                    scope="col"
                    style={{ width: 34, textAlign: 'center' }}
                  >
                    <span className="sr-only">Select row</span>
                  </th>
                ) : null}
                {columns.map((col, colIndex) => {
                  const isPk = col.pkPosition > 0;
                  const isFk = col.foreignKeys.length > 0;
                  const isSorted = sort?.column === col.name;
                  const ariaSort = isSorted
                    ? sort.direction === 'asc'
                      ? 'ascending'
                      : 'descending'
                    : 'none';
                  const fkSummary = col.foreignKeys
                    .map((fk) => `${fk.toTable}.${fk.toColumn}`)
                    .join(', ');

                  return (
                    <th
                      key={col.name}
                      className="sq-grid-th"
                      scope="col"
                      role="columnheader"
                      aria-colindex={colIndex + (isReadOnlyView ? 1 : 2)}
                      aria-sort={ariaSort}
                    >
                      <button
                        type="button"
                        className="sq-grid-th-btn"
                        onClick={() => handleSortClick(col.name)}
                        title={`Sort by ${col.name} (${col.type})${
                          isPk ? ' · Primary Key' : ''
                        }${isFk ? ` · FK → ${fkSummary}` : ''}`}
                      >
                        {isPk ? (
                          <>
                            <MaterialKeyIcon variant="filled" size={14} label="Primary key" />{' '}
                          </>
                        ) : null}
                        {isFk ? (
                          <>
                            <MaterialKeyIcon
                              variant="outlined"
                              size={14}
                              label={`Foreign key to ${fkSummary}`}
                            />{' '}
                          </>
                        ) : null}
                        <span>{col.name}</span>
                        {isSorted ? (
                          <span aria-hidden="true">{sort.direction === 'asc' ? '▲' : '▼'}</span>
                        ) : null}
                      </button>
                      <div className="sq-grid-th-meta">
                        <span>{col.type}</span>
                        {col.notNull && !isPk ? <span>NN</span> : null}
                        {isFk ? <span>→ {fkSummary}</span> : null}
                      </div>
                    </th>
                  );
                })}
              </tr>
              <tr role="row" aria-label="Column filters">
                {!isReadOnlyView ? (
                  <th className="sq-grid-filter-th" style={{ textAlign: 'center' }}>
                    {activeFilterCount > 0 ? (
                      <button
                        type="button"
                        className="sq-btn ghost"
                        style={{ minHeight: 20, padding: '0 4px', fontSize: 11 }}
                        onClick={clearAllFilters}
                        title="Clear all column filters"
                        aria-label="Clear all column filters"
                      >
                        ✕
                      </button>
                    ) : null}
                  </th>
                ) : null}
                {columns.map((col) => (
                  <th key={`filter-${col.name}`} className="sq-grid-filter-th">
                    <input
                      type="search"
                      className="sq-grid-filter-input"
                      value={draftFilters[col.name] ?? ''}
                      placeholder="Filter…"
                      aria-label={`Filter ${col.name}`}
                      title={`Filter ${col.name} (contains by default; supports =exact, >n, <n, IS NULL, IS NOT NULL)`}
                      onChange={(e) => handleHeaderFilterChange(col.name, e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          commitDraftFilters(draftFilters);
                        } else if (e.key === 'Escape' && draftFilters[col.name]) {
                          e.preventDefault();
                          const next = { ...draftFilters };
                          delete next[col.name];
                          setDraftFilters(next);
                          commitDraftFilters(next);
                        }
                      }}
                    />
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {paddingTop > 0 ? (
                <tr aria-hidden="true">
                  <td
                    colSpan={columns.length + (isReadOnlyView ? 0 : 1)}
                    style={{ height: paddingTop, padding: 0, border: 'none' }}
                  />
                </tr>
              ) : null}

              {virtualItems.map((virtualRow) => {
                const rowIndex = virtualRow.index;
                const isStagedInsert = rowIndex >= rows.length;

                if (isStagedInsert) {
                  const insertEntry = stagedState.pendingInserts[rowIndex - rows.length];
                  return (
                    <tr
                      key={`insert-${insertEntry.id}`}
                      role="row"
                      aria-rowindex={page * pageSize + rowIndex + 1}
                      className="sq-grid-tr staged-insert"
                    >
                      {!isReadOnlyView ? (
                        <td className="sq-grid-td" style={{ textAlign: 'center' }}>
                          <span title="Staged insert">+</span>
                        </td>
                      ) : null}
                      {columns.map((col) => {
                        const input = insertEntry.values[col.name];
                        const cell = input ? stagedInputToDisplayCell(input) : { kind: 'null' as const };
                        return (
                          <td key={col.name} className="sq-grid-td" role="gridcell">
                            {cell.kind === 'null' ? (
                              <span className="sq-null-pill">
                                {col.defaultValue !== null ? `DEFAULT (${col.defaultValue})` : 'NULL'}
                              </span>
                            ) : (
                              <span className="sq-cell-text">{formatCellDisplay(cell)}</span>
                            )}
                          </td>
                        );
                      })}
                    </tr>
                  );
                }

                const row = rows[rowIndex];
                const rowKey = row.rowId ? serializeRowIdentifier(row.rowId) : `row-${rowIndex}`;
                const isDeleted = stagedState.deletedKeys.has(rowKey);
                const isSelected = selectedRowKeys.has(rowKey);
                const rowModifiedMap = stagedState.updatedCells.get(rowKey);

                return (
                  <tr
                    key={rowKey}
                    role="row"
                    aria-rowindex={page * pageSize + rowIndex + 1}
                    aria-selected={isSelected}
                    className={`sq-grid-tr ${isSelected ? 'selected' : ''} ${
                      isDeleted ? 'staged-delete' : ''
                    }`}
                  >
                    {!isReadOnlyView ? (
                      <td className="sq-grid-td" style={{ textAlign: 'center' }}>
                        <input
                          type="checkbox"
                          checked={isSelected}
                          disabled={!row.rowId || isDeleted}
                          onChange={() => toggleRowSelection(rowKey)}
                          aria-label={`Select row ${page * pageSize + rowIndex + 1}`}
                        />
                      </td>
                    ) : null}

                    {columns.map((col, colIndex) => {
                      const stagedOverride = rowModifiedMap?.get(col.name);
                      const cell: CellValue = stagedOverride
                        ? stagedInputToDisplayCell(stagedOverride)
                        : row.cells[colIndex] ?? { kind: 'null' };
                      const isEditingThis =
                        editing?.rowKey === rowKey && editing.colIndex === colIndex;
                      const isFk = col.foreignKeys.length > 0 && cell.kind !== 'null';
                      const isFocusable =
                        focusedPos.row === rowIndex && focusedPos.col === colIndex;

                      return (
                        <td
                          key={col.name}
                          role="gridcell"
                          aria-colindex={colIndex + (isReadOnlyView ? 1 : 2)}
                          tabIndex={isFocusable ? 0 : -1}
                          className={`sq-grid-td ${stagedOverride ? 'staged-modified' : ''}`}
                          onClick={() => setFocusedPos({ row: rowIndex, col: colIndex })}
                          onDoubleClick={() => beginEdit(row, colIndex)}
                          onKeyDown={(e) => handleCellKeyDown(e, rowIndex, colIndex, row, col)}
                        >
                          {isEditingThis ? (
                            <div className="sq-inline-editor">
                              <input
                                type="text"
                                className="sq-input"
                                value={editing.draft}
                                disabled={editing.isNull}
                                autoFocus
                                aria-label={`Edit ${col.name}`}
                                onChange={(e) =>
                                  setEditing((prev) =>
                                    prev ? { ...prev, draft: e.target.value } : null
                                  )
                                }
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter') {
                                    e.preventDefault();
                                    commitInlineEdit();
                                  } else if (e.key === 'Escape') {
                                    e.preventDefault();
                                    setEditing(null);
                                  }
                                }}
                              />
                              <label className="sq-checkbox-label" title="Set value to NULL">
                                <input
                                  type="checkbox"
                                  checked={editing.isNull}
                                  onChange={(e) =>
                                    setEditing((prev) =>
                                      prev ? { ...prev, isNull: e.target.checked } : null
                                    )
                                  }
                                />
                                <span>NULL</span>
                              </label>
                              <button
                                type="button"
                                className="sq-btn primary"
                                onClick={commitInlineEdit}
                              >
                                ✓
                              </button>
                              <button
                                type="button"
                                className="sq-btn ghost"
                                onClick={() => setEditing(null)}
                              >
                                ✕
                              </button>
                            </div>
                          ) : (
                            <div className="sq-cell-content">
                              {isFk ? (
                                <button
                                  type="button"
                                  className="sq-fk-btn"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    onFollowForeignKey(col.foreignKeys[0], row);
                                  }}
                                  title={`View related record in ${col.foreignKeys[0].toTable}.${col.foreignKeys[0].toColumn} (F12)`}
                                  aria-label={`View related ${col.foreignKeys[0].toTable} record where ${col.foreignKeys[0].toColumn} is ${formatCellDisplay(cell)}`}
                                >
                                  <MaterialKeyIcon variant="outlined" size={13} />
                                  <span className="sq-cell-text">{formatCellDisplay(cell)}</span>
                                  <span aria-hidden="true">↗</span>
                                </button>
                              ) : cell.kind === 'null' ? (
                                <span className="sq-null-pill">NULL</span>
                              ) : cell.kind === 'blob' ? (
                                <button
                                  type="button"
                                  className="sq-fk-btn"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    if (row.rowId) {
                                      onInspectCell(row.rowId, col, row);
                                    }
                                  }}
                                  title="Inspect BLOB data"
                                >
                                  <span className="sq-blob-pill">{formatCellDisplay(cell)}</span>
                                </button>
                              ) : cell.kind === 'text' && cell.truncated ? (
                                <button
                                  type="button"
                                  className="sq-fk-btn"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    if (row.rowId) {
                                      onInspectCell(row.rowId, col, row);
                                    }
                                  }}
                                  title="Text truncated for speed — click to inspect full value"
                                >
                                  <span className="sq-cell-text">{formatCellDisplay(cell)}</span>
                                </button>
                              ) : (
                                <span className="sq-cell-text" title={formatCellDisplay(cell)}>
                                  {formatCellDisplay(cell)}
                                </span>
                              )}
                            </div>
                          )}
                        </td>
                      );
                    })}
                  </tr>
                );
              })}

              {paddingBottom > 0 ? (
                <tr aria-hidden="true">
                  <td
                    colSpan={columns.length + (isReadOnlyView ? 0 : 1)}
                    style={{ height: paddingBottom, padding: 0, border: 'none' }}
                  />
                </tr>
              ) : null}

              {totalRenderedRows === 0 && !loading ? (
                <tr>
                  <td
                    colSpan={columns.length + (isReadOnlyView ? 0 : 1)}
                    style={{ padding: 28, textAlign: 'center', color: 'var(--sq-muted)' }}
                  >
                    No records match the current view.
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        )}
      </div>

      {/* Pagination Footer */}
      <footer className="sq-footer" aria-label="Pagination and row summary">
        <div className="sq-toolbar-group">
          <span>
            Showing rows {rows.length === 0 ? 0 : page * pageSize + 1}–
            {page * pageSize + rows.length}
            {exactRowCount !== null
              ? ` of ${exactRowCount.toLocaleString()}`
              : activeData?.totalCount !== null && activeData?.totalCount !== undefined
              ? ` (~${activeData.totalCount.toLocaleString()} est.)`
              : ''}
          </span>
          {exactRowCount === null ? (
            <button
              type="button"
              className="sq-btn ghost"
              onClick={onRequestExactCount}
              disabled={countingRows}
              title="Run exact COUNT(*) on this table"
            >
              {countingRows ? 'Counting…' : 'Count exact rows'}
            </button>
          ) : null}
          {activeData ? (
            <span style={{ color: 'var(--sq-muted)' }}>({activeData.durationMs} ms)</span>
          ) : null}
        </div>

        <div className="sq-toolbar-group">
          <label htmlFor="sq-page-size-select" style={{ color: 'var(--sq-muted)' }}>
            Page size:
          </label>
          <select
            id="sq-page-size-select"
            className="sq-select"
            value={pageSize}
            onChange={(e) => onPageSizeChange(Number(e.target.value))}
          >
            <option value={50}>50</option>
            <option value={100}>100</option>
            <option value={250}>250</option>
            <option value={500}>500</option>
            <option value={1000}>1000</option>
          </select>
          <button
            type="button"
            className="sq-btn ghost"
            disabled={page === 0 || loading}
            onClick={() => onPageChange(0)}
            aria-label="First page"
          >
            ⏮
          </button>
          <button
            type="button"
            className="sq-btn ghost"
            disabled={page === 0 || loading}
            onClick={() => onPageChange(Math.max(0, page - 1))}
            aria-label="Previous page"
          >
            ◀ Prev
          </button>
          <span aria-current="page">Page {page + 1}</span>
          <button
            type="button"
            className="sq-btn ghost"
            disabled={!activeData?.hasMore || loading}
            onClick={() => onPageChange(page + 1)}
            aria-label="Next page"
          >
            Next ▶
          </button>
        </div>
      </footer>
    </section>
  );
};
