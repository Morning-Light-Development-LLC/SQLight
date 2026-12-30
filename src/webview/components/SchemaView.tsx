// SPDX-License-Identifier: AGPL-3.0-or-later
import React from 'react';
import { MaterialKeyIcon } from './icons/MaterialKeyIcon';
import type { TableSchema } from '../../shared/types';

interface SchemaViewProps {
  readonly table: TableSchema;
  readonly onNavigateTable: (tableName: string) => void;
}

/**
 * Displays complete table structure: fields, data types, Primary/Foreign Key Material Symbols icons,
 * nullability, defaults, indexes, triggers, and CREATE DDL.
 */
export const SchemaView: React.FC<SchemaViewProps> = ({ table, onNavigateTable }) => {
  return (
    <section
      style={{ flex: 1, overflow: 'auto', padding: 16, display: 'flex', flexDirection: 'column', gap: 18 }}
      aria-label={`Schema details for ${table.name}`}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <h2 style={{ margin: 0, fontSize: 15 }}>{table.name}</h2>
        <span className="sq-badge">{table.type.toUpperCase()}</span>
        {table.withoutRowId && table.type === 'table' ? (
          <span className="sq-badge">WITHOUT ROWID</span>
        ) : null}
        <span style={{ fontSize: 12, color: 'var(--sq-muted)' }}>
          {table.columns.length} columns · {table.indexes.length} indexes ·{' '}
          {table.foreignKeys.length} foreign keys
        </span>
      </div>

      {/* Columns Table */}
      <div>
        <h3 style={{ margin: '0 0 8px 0', fontSize: 13 }}>Fields &amp; Data Types</h3>
        <div style={{ overflowX: 'auto', border: '1px solid var(--sq-border)', borderRadius: 'var(--sq-radius-md)' }}>
          <table className="sq-grid-table" style={{ width: '100%' }}>
            <thead className="sq-grid-thead">
              <tr>
                <th className="sq-grid-th" scope="col">Key</th>
                <th className="sq-grid-th" scope="col">Field Name</th>
                <th className="sq-grid-th" scope="col">Data Type</th>
                <th className="sq-grid-th" scope="col">Nullable</th>
                <th className="sq-grid-th" scope="col">Default</th>
                <th className="sq-grid-th" scope="col">References</th>
              </tr>
            </thead>
            <tbody>
              {table.columns.map((col) => {
                const isPk = col.pkPosition > 0;
                const isFk = col.foreignKeys.length > 0;
                return (
                  <tr key={col.name} className="sq-grid-tr">
                    <td className="sq-grid-td" style={{ width: 64 }}>
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                        {isPk ? (
                          <MaterialKeyIcon
                            variant="filled"
                            size={15}
                            label={`Primary key #${col.pkPosition}`}
                          />
                        ) : null}
                        {isFk ? (
                          <MaterialKeyIcon variant="outlined" size={15} label="Foreign key" />
                        ) : null}
                        {!isPk && !isFk ? <span style={{ color: 'var(--sq-muted)' }}>—</span> : null}
                      </span>
                    </td>
                    <td className="sq-grid-td" style={{ fontWeight: isPk ? 600 : 400 }}>
                      {col.name}
                      {col.isGenerated ? (
                        <span className="sq-badge" style={{ marginLeft: 6 }}>
                          GENERATED
                        </span>
                      ) : null}
                    </td>
                    <td className="sq-grid-td" style={{ fontFamily: 'var(--vscode-editor-font-family)' }}>
                      {col.type}
                    </td>
                    <td className="sq-grid-td">{col.notNull ? 'NOT NULL' : 'NULL'}</td>
                    <td className="sq-grid-td" style={{ fontFamily: 'var(--vscode-editor-font-family)' }}>
                      {col.defaultValue !== null ? col.defaultValue : <span className="sq-null-pill">None</span>}
                    </td>
                    <td className="sq-grid-td">
                      {isFk ? (
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                          {col.foreignKeys.map((fk) => (
                            <button
                              key={`${fk.id}-${fk.seq}`}
                              type="button"
                              className="sq-fk-btn"
                              onClick={() => onNavigateTable(fk.toTable)}
                            >
                              <MaterialKeyIcon variant="outlined" size={13} />
                              <span>
                                {fk.toTable}.{fk.toColumn}
                              </span>
                            </button>
                          ))}
                        </div>
                      ) : (
                        <span style={{ color: 'var(--sq-muted)' }}>—</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* Indexes */}
      {table.indexes.length > 0 ? (
        <div>
          <h3 style={{ margin: '0 0 8px 0', fontSize: 13 }}>Indexes</h3>
          <div style={{ overflowX: 'auto', border: '1px solid var(--sq-border)', borderRadius: 'var(--sq-radius-md)' }}>
            <table className="sq-grid-table" style={{ width: '100%' }}>
              <thead className="sq-grid-thead">
                <tr>
                  <th className="sq-grid-th" scope="col">Name</th>
                  <th className="sq-grid-th" scope="col">Unique</th>
                  <th className="sq-grid-th" scope="col">Columns</th>
                </tr>
              </thead>
              <tbody>
                {table.indexes.map((idx) => (
                  <tr key={idx.name} className="sq-grid-tr">
                    <td className="sq-grid-td">{idx.name}</td>
                    <td className="sq-grid-td">{idx.unique ? 'UNIQUE' : 'No'}</td>
                    <td className="sq-grid-td" style={{ fontFamily: 'var(--vscode-editor-font-family)' }}>
                      {idx.columns.join(', ')}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : null}

      {/* Triggers */}
      {table.triggers.length > 0 ? (
        <div>
          <h3 style={{ margin: '0 0 8px 0', fontSize: 13 }}>Triggers</h3>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {table.triggers.map((trig) => (
              <div key={trig.name}>
                <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 4 }}>{trig.name}</div>
                <pre className="sq-code-block">{trig.sql}</pre>
              </div>
            ))}
          </div>
        </div>
      ) : null}

      {/* DDL */}
      {table.sql ? (
        <div>
          <h3 style={{ margin: '0 0 8px 0', fontSize: 13 }}>Definition SQL</h3>
          <pre className="sq-code-block">{table.sql};</pre>
        </div>
      ) : null}
    </section>
  );
};
