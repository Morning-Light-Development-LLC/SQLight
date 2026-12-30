// SPDX-License-Identifier: AGPL-3.0-or-later
import React, { useEffect } from 'react';
import { MaterialKeyIcon } from './icons/MaterialKeyIcon';
import type {
  CellValue,
  ForeignKeyRef,
  RelatedRecordResult,
  TableRow,
} from '../../shared/types';

export interface FkBreadcrumbEntry {
  readonly label: string;
  readonly result: RelatedRecordResult;
}

interface FkPeekDrawerProps {
  readonly stack: readonly FkBreadcrumbEntry[];
  readonly loading: boolean;
  readonly error: string | null;
  readonly onClose: () => void;
  readonly onNavigateBreadcrumb: (index: number) => void;
  readonly onFollowNestedFk: (fk: ForeignKeyRef, row: TableRow) => void;
  readonly onOpenInTable: (tableName: string, filterColumn: string, filterValue: string) => void;
}

function formatPreviewValue(cell: CellValue): string {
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
      return `[BLOB ${cell.byteLength} B] 0x${cell.previewHex.slice(0, 32)}`;
  }
}

/**
 * Accessible slide-over drawer for inspecting related foreign-key records,
 * with breadcrumb history for multi-hop relationship traversal.
 */
export const FkPeekDrawer: React.FC<FkPeekDrawerProps> = ({
  stack,
  loading,
  error,
  onClose,
  onNavigateBreadcrumb,
  onFollowNestedFk,
  onOpenInTable,
}) => {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const current = stack[stack.length - 1];
  if (!current && !loading) {
    return null;
  }

  const firstCriterionEntry = current ? Object.entries(current.result.criteria)[0] : null;

  return (
    <div
      className="sq-drawer-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <div
        className="sq-drawer"
        role="dialog"
        aria-modal="true"
        aria-labelledby="fk-drawer-title"
      >
        <div className="sq-panel-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
            <MaterialKeyIcon variant="outlined" size={16} label="Foreign key relation" />
            <h2
              id="fk-drawer-title"
              style={{
                margin: 0,
                fontSize: 13,
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
            >
              {current ? `Related Record: ${current.result.table.name}` : 'Loading Related Record…'}
            </h2>
          </div>
          <button
            type="button"
            className="sq-btn ghost"
            onClick={onClose}
            aria-label="Close related record drawer"
          >
            ✕
          </button>
        </div>

        {/* Breadcrumb trail for chained foreign-key hops */}
        {stack.length > 0 ? (
          <nav
            aria-label="Foreign key navigation history"
            style={{
              padding: '6px 14px',
              borderBottom: '1px solid var(--sq-border)',
              background: 'var(--sq-sidebar-bg)',
            }}
          >
            <div className="sq-breadcrumbs">
              {stack.map((entry, idx) => (
                <React.Fragment key={`${entry.label}-${idx}`}>
                  {idx > 0 ? <span aria-hidden="true">→</span> : null}
                  {idx === stack.length - 1 ? (
                    <span aria-current="page" style={{ fontWeight: 600 }}>
                      {entry.label}
                    </span>
                  ) : (
                    <button
                      type="button"
                      className="sq-crumb-btn"
                      onClick={() => onNavigateBreadcrumb(idx)}
                    >
                      {entry.label}
                    </button>
                  )}
                </React.Fragment>
              ))}
            </div>
          </nav>
        ) : null}

        <div className="sq-panel-body" tabIndex={0} aria-label="Related record fields">
          {loading ? (
            <div role="status" style={{ color: 'var(--sq-muted)' }}>
              Fetching related record…
            </div>
          ) : error ? (
            <div className="sq-alert error" role="alert" style={{ margin: 0 }}>
              {error}
            </div>
          ) : current && current.result.rows.length === 0 ? (
            <div className="sq-empty" style={{ padding: 24 }}>
              <strong>Referenced record not found</strong>
              <span style={{ fontSize: 12 }}>
                No row in <code>{current.result.table.name}</code> matches the referenced key.
              </span>
            </div>
          ) : current ? (
            current.result.rows.map((row, rowIdx) => (
              <div
                key={rowIdx}
                style={{
                  border: '1px solid var(--sq-border)',
                  borderRadius: 'var(--sq-radius-md)',
                  overflow: 'hidden',
                  flexShrink: 0,
                }}
              >
                {current.result.rows.length > 1 ? (
                  <div
                    style={{
                      padding: '5px 10px',
                      background: 'var(--sq-widget-bg)',
                      borderBottom: '1px solid var(--sq-border)',
                      fontSize: 11,
                      fontWeight: 600,
                    }}
                  >
                    Match #{rowIdx + 1}
                  </div>
                ) : null}
                <dl style={{ margin: 0 }}>
                  {current.result.table.columns.map((col, colIdx) => {
                    const cell = row.cells[colIdx] ?? { kind: 'null' as const };
                    const isPk = col.pkPosition > 0;
                    const isFk = col.foreignKeys.length > 0 && cell.kind !== 'null';

                    return (
                      <div
                        key={col.name}
                        style={{
                          display: 'grid',
                          gridTemplateColumns: 'minmax(110px, 40%) 1fr',
                          gap: 8,
                          padding: '6px 10px',
                          borderBottom:
                            colIdx < current.result.table.columns.length - 1
                              ? '1px solid var(--sq-border)'
                              : 'none',
                          alignItems: 'start',
                        }}
                      >
                        <dt
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: 5,
                            fontSize: 12,
                            fontWeight: 600,
                            overflow: 'hidden',
                          }}
                        >
                          {isPk ? (
                            <MaterialKeyIcon variant="filled" size={13} label="Primary key" />
                          ) : null}
                          {col.foreignKeys.length > 0 ? (
                            <MaterialKeyIcon variant="outlined" size={13} label="Foreign key" />
                          ) : null}
                          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
                            {col.name}
                          </span>
                          <span className="sq-col-type">{col.type}</span>
                        </dt>
                        <dd
                          style={{
                            margin: 0,
                            fontFamily: 'var(--vscode-editor-font-family)',
                            fontSize: 12,
                            wordBreak: 'break-word',
                          }}
                        >
                          {isFk ? (
                            <button
                              type="button"
                              className="sq-fk-btn"
                              onClick={() => onFollowNestedFk(col.foreignKeys[0], row)}
                              title={`Follow foreign key to ${col.foreignKeys[0].toTable}.${col.foreignKeys[0].toColumn}`}
                            >
                              <MaterialKeyIcon variant="outlined" size={13} />
                              <span>{formatPreviewValue(cell)}</span>
                              <span aria-hidden="true">↗</span>
                            </button>
                          ) : cell.kind === 'null' ? (
                            <span className="sq-null-pill">NULL</span>
                          ) : (
                            <span>{formatPreviewValue(cell)}</span>
                          )}
                        </dd>
                      </div>
                    );
                  })}
                </dl>
              </div>
            ))
          ) : null}
        </div>

        {current && firstCriterionEntry ? (
          <div className="sq-panel-footer">
            <button
              type="button"
              className="sq-btn primary"
              onClick={() => {
                const [colName, val] = firstCriterionEntry;
                const strVal =
                  val.kind === 'null' ? '' : val.kind === 'blob' ? val.hex : String(val.value);
                onOpenInTable(current.result.table.name, colName, strVal);
              }}
            >
              Open in {current.result.table.name} Table View
            </button>
          </div>
        ) : null}
      </div>
    </div>
  );
};
