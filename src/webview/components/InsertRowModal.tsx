// SPDX-License-Identifier: AGPL-3.0-or-later
import React, { useEffect, useState } from 'react';
import { MaterialKeyIcon } from './icons/MaterialKeyIcon';
import type { CellInputValue, ColumnSchema, TableSchema } from '../../shared/types';

interface InsertRowModalProps {
  readonly table: TableSchema;
  readonly onCancel: () => void;
  readonly onSubmit: (values: Record<string, CellInputValue>) => void;
}

interface FieldDraft {
  value: string;
  isNull: boolean;
  useDefault: boolean;
}

function buildInitialDrafts(columns: readonly ColumnSchema[]): Record<string, FieldDraft> {
  const drafts: Record<string, FieldDraft> = {};
  for (const col of columns) {
    if (col.isGenerated) {
      continue;
    }
    const isAutoPk = col.pkPosition > 0 && col.type.toUpperCase() === 'INTEGER';
    drafts[col.name] = {
      value: '',
      isNull: !col.notNull && col.defaultValue === null && !isAutoPk,
      useDefault: isAutoPk || col.defaultValue !== null,
    };
  }
  return drafts;
}

/**
 * Accessible modal form for inserting a new record into the selected table.
 */
export const InsertRowModal: React.FC<InsertRowModalProps> = ({ table, onCancel, onSubmit }) => {
  const writableColumns = table.columns.filter((c) => !c.isGenerated);
  const [drafts, setDrafts] = useState<Record<string, FieldDraft>>(() =>
    buildInitialDrafts(table.columns)
  );

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onCancel();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onCancel]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const values: Record<string, CellInputValue> = {};

    for (const col of writableColumns) {
      const draft = drafts[col.name];
      if (!draft || draft.useDefault) {
        continue;
      }
      if (draft.isNull) {
        values[col.name] = { kind: 'null' };
        continue;
      }
      const upperType = col.type.toUpperCase();
      if (upperType.includes('BLOB')) {
        values[col.name] = {
          kind: 'blob',
          hex: draft.value.replace(/^0x/i, '').replace(/\s+/g, ''),
        };
      } else if (
        (upperType.includes('INT') ||
          upperType.includes('REAL') ||
          upperType.includes('FLOA') ||
          upperType.includes('DOUB') ||
          upperType.includes('NUM')) &&
        draft.value.trim() !== '' &&
        !Number.isNaN(Number(draft.value.trim()))
      ) {
        values[col.name] = { kind: 'number', value: draft.value.trim() };
      } else {
        values[col.name] = { kind: 'text', value: draft.value };
      }
    }

    onSubmit(values);
  };

  return (
    <div
      className="sq-modal-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          onCancel();
        }
      }}
    >
      <form
        className="sq-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="insert-row-title"
        onSubmit={handleSubmit}
      >
        <div className="sq-panel-header">
          <h2 id="insert-row-title" style={{ margin: 0, fontSize: 14 }}>
            Insert Record into {table.name}
          </h2>
          <button
            type="button"
            className="sq-btn ghost"
            onClick={onCancel}
            aria-label="Close insert dialog"
          >
            ✕
          </button>
        </div>

        <div className="sq-panel-body">
          {writableColumns.map((col, idx) => {
            const draft = drafts[col.name];
            const isPk = col.pkPosition > 0;
            const isFk = col.foreignKeys.length > 0;
            const inputId = `insert-col-${col.name}`;

            return (
              <div key={col.name} className="sq-field">
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                  }}
                >
                  <label
                    htmlFor={inputId}
                    style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}
                  >
                    {isPk ? <MaterialKeyIcon variant="filled" size={13} label="Primary key" /> : null}
                    {isFk ? (
                      <MaterialKeyIcon
                        variant="outlined"
                        size={13}
                        label={`Foreign key to ${col.foreignKeys[0].toTable}.${col.foreignKeys[0].toColumn}`}
                      />
                    ) : null}
                    <span>{col.name}</span>
                    <span className="sq-col-type">{col.type}</span>
                    {col.notNull ? <span className="sq-col-type">NOT NULL</span> : null}
                  </label>
                  <div style={{ display: 'flex', gap: 10 }}>
                    {col.defaultValue !== null || isPk ? (
                      <label className="sq-checkbox-label">
                        <input
                          type="checkbox"
                          checked={draft.useDefault}
                          onChange={(e) =>
                            setDrafts((prev) => ({
                              ...prev,
                              [col.name]: {
                                ...prev[col.name],
                                useDefault: e.target.checked,
                                isNull: false,
                              },
                            }))
                          }
                        />
                        <span>Default</span>
                      </label>
                    ) : null}
                    {!col.notNull ? (
                      <label className="sq-checkbox-label">
                        <input
                          type="checkbox"
                          checked={draft.isNull}
                          onChange={(e) =>
                            setDrafts((prev) => ({
                              ...prev,
                              [col.name]: {
                                ...prev[col.name],
                                isNull: e.target.checked,
                                useDefault: false,
                              },
                            }))
                          }
                        />
                        <span>NULL</span>
                      </label>
                    ) : null}
                  </div>
                </div>
                <input
                  id={inputId}
                  type="text"
                  className="sq-input"
                  autoFocus={idx === 0}
                  disabled={draft.isNull || draft.useDefault}
                  value={draft.value}
                  placeholder={
                    draft.useDefault
                      ? col.defaultValue !== null
                        ? `DEFAULT (${col.defaultValue})`
                        : 'Auto-generated'
                      : draft.isNull
                      ? 'NULL'
                      : col.type.toUpperCase().includes('BLOB')
                      ? 'Hex bytes (e.g. DE AD BE EF)'
                      : `Enter ${col.type}`
                  }
                  onChange={(e) =>
                    setDrafts((prev) => ({
                      ...prev,
                      [col.name]: {
                        ...prev[col.name],
                        value: e.target.value,
                        isNull: false,
                        useDefault: false,
                      },
                    }))
                  }
                />
              </div>
            );
          })}
        </div>

        <div className="sq-panel-footer">
          <button type="button" className="sq-btn ghost" onClick={onCancel}>
            Cancel
          </button>
          <button type="submit" className="sq-btn primary">
            Add Record
          </button>
        </div>
      </form>
    </div>
  );
};
