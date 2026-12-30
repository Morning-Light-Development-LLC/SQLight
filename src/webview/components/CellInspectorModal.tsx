// SPDX-License-Identifier: AGPL-3.0-or-later
import React, { useEffect, useMemo, useState } from 'react';
import type { CellInputValue, CellValue, ColumnSchema } from '../../shared/types';

interface CellInspectorModalProps {
  readonly column: ColumnSchema;
  readonly value: CellValue | null;
  readonly loading: boolean;
  readonly readOnly: boolean;
  readonly exporting?: boolean;
  readonly onClose: () => void;
  readonly onSave?: (input: CellInputValue) => void;
  readonly onExportToFile?: () => void;
}

/**
 * Accessible modal for viewing and editing TEXT or BLOB cells fetched on demand,
 * enforcing a 1 MB inline preview cap with streaming "Save Cell to File…" export.
 */
export const CellInspectorModal: React.FC<CellInspectorModalProps> = ({
  column,
  value,
  loading,
  readOnly,
  exporting = false,
  onClose,
  onSave,
  onExportToFile,
}) => {
  const [draft, setDraft] = useState('');
  const [prettyJson, setPrettyJson] = useState(false);

  useEffect(() => {
    if (!value) {
      return;
    }
    if (value.kind === 'text') {
      setDraft(value.value);
    } else if (value.kind === 'blob') {
      setDraft(value.previewHex);
    } else if (value.kind === 'integer' || value.kind === 'real') {
      setDraft(String(value.value));
    } else {
      setDraft('');
    }
  }, [value]);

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

  const formattedJson = useMemo(() => {
    if (!prettyJson || value?.kind !== 'text') {
      return null;
    }
    try {
      return JSON.stringify(JSON.parse(draft), null, 2);
    } catch {
      return null;
    }
  }, [prettyJson, value, draft]);

  const isTruncated = Boolean(
    value && (value.kind === 'text' || value.kind === 'blob') && value.truncated
  );
  const canEdit = !readOnly && !isTruncated && Boolean(onSave) && Boolean(value) && value?.kind !== 'null';

  const handleSave = () => {
    if (!canEdit || !onSave || !value) {
      return;
    }
    if (value.kind === 'blob') {
      onSave({ kind: 'blob', hex: draft.replace(/\s+/g, '') });
    } else {
      onSave({ kind: 'text', value: draft });
    }
    onClose();
  };

  return (
    <div
      className="sq-modal-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <div
        className="sq-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="cell-inspector-title"
      >
        <div className="sq-panel-header">
          <h2 id="cell-inspector-title" style={{ margin: 0, fontSize: 14 }}>
            Cell Inspector — {column.name}{' '}
            <span className="sq-col-type">({column.type})</span>
          </h2>
          <button
            type="button"
            className="sq-btn ghost"
            onClick={onClose}
            aria-label="Close cell inspector"
          >
            ✕
          </button>
        </div>

        <div className="sq-panel-body">
          {loading || !value ? (
            <div role="status" style={{ color: 'var(--sq-muted)' }}>
              Loading full cell value from disk…
            </div>
          ) : (
            <>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <span style={{ fontSize: 12, color: 'var(--sq-muted)' }}>
                  Kind: <strong>{value.kind.toUpperCase()}</strong>
                  {'byteLength' in value && value.byteLength !== undefined
                    ? ` · ${value.byteLength.toLocaleString()} bytes`
                    : ''}
                </span>
                {value.kind === 'text' ? (
                  <label className="sq-checkbox-label">
                    <input
                      type="checkbox"
                      checked={prettyJson}
                      onChange={(e) => setPrettyJson(e.target.checked)}
                    />
                    <span>Pretty-print JSON</span>
                  </label>
                ) : null}
              </div>

              {isTruncated ? (
                <div className="sq-alert error" role="alert" style={{ margin: 0, fontSize: 12 }}>
                  Inline inspection is capped at 1 MB for safety. In-place editing is disabled so
                  this cell cannot be accidentally overwritten with a truncated prefix. Use{' '}
                  <strong>Save Cell to File…</strong> to export the full value.
                </div>
              ) : null}

              {prettyJson && formattedJson !== null ? (
                <pre className="sq-code-block" style={{ maxHeight: '50vh' }}>
                  {formattedJson}
                </pre>
              ) : (
                <textarea
                  className="sq-textarea"
                  aria-label={`Full value of ${column.name}`}
                  style={{
                    minHeight: 220,
                    fontFamily: 'var(--vscode-editor-font-family)',
                    resize: 'vertical',
                  }}
                  readOnly={readOnly || isTruncated || value.kind === 'null'}
                  value={value.kind === 'null' ? 'NULL' : draft}
                  onChange={(e) => setDraft(e.target.value)}
                />
              )}
            </>
          )}
        </div>

        <div className="sq-panel-footer">
          {onExportToFile && value && value.kind !== 'null' ? (
            <button
              type="button"
              className="sq-btn"
              disabled={loading || exporting}
              onClick={onExportToFile}
            >
              {exporting ? 'Saving…' : 'Save Cell to File…'}
            </button>
          ) : null}
          <button type="button" className="sq-btn ghost" onClick={onClose}>
            Close
          </button>
          {canEdit ? (
            <button type="button" className="sq-btn primary" onClick={handleSave}>
              Apply Edit
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
};
