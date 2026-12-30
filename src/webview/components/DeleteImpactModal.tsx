// SPDX-License-Identifier: AGPL-3.0-or-later
import React, { useEffect } from 'react';
import { MaterialKeyIcon } from './icons/MaterialKeyIcon';
import type { DeleteImpactAnalysis } from '../../shared/types';

interface DeleteImpactModalProps {
  readonly analysis: DeleteImpactAnalysis;
  readonly foreignKeysEnabled: boolean;
  readonly autoCommit: boolean;
  readonly onCancel: () => void;
  readonly onDeleteSelectedOnly: () => void;
  readonly onDeleteWithAssociated: () => void;
}

/**
 * Accessible confirmation dialog shown when deleting records referenced by other tables,
 * allowing users to either keep default FK protection or explicitly include associated records.
 */
export const DeleteImpactModal: React.FC<DeleteImpactModalProps> = ({
  analysis,
  foreignKeysEnabled,
  autoCommit,
  onCancel,
  onDeleteSelectedOnly,
  onDeleteWithAssociated,
}) => {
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

  const explicitDeleteCount = analysis.cascadeOperations.length;

  return (
    <div
      className="sq-modal-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          onCancel();
        }
      }}
    >
      <div
        className="sq-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="delete-impact-title"
      >
        <div className="sq-panel-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <MaterialKeyIcon variant="outlined" size={16} label="Foreign key references" />
            <h2 id="delete-impact-title" style={{ margin: 0, fontSize: 14 }}>
              Referenced Records Found — {analysis.tableName}
            </h2>
          </div>
          <button
            type="button"
            className="sq-btn ghost"
            onClick={onCancel}
            aria-label="Cancel delete"
          >
            ✕
          </button>
        </div>

        <div className="sq-panel-body">
          <p style={{ margin: 0, fontSize: 12 }}>
            You selected <strong>{analysis.targetCount}</strong> record(s) in{' '}
            <code>{analysis.tableName}</code>, which are referenced by the following related
            tables:
          </p>

          {analysis.hasBlockingReferences && foreignKeysEnabled ? (
            <div className="sq-alert error" role="alert" style={{ margin: 0 }}>
              One or more referencing tables use <strong>NO ACTION / RESTRICT</strong>. Deleting
              only the selected record(s) will fail with a foreign key constraint error unless you
              also include the associated records.
            </div>
          ) : null}

          {analysis.truncated ? (
            <div className="sq-alert error" role="alert" style={{ margin: 0 }}>
              More than 5,000 associated records were found. Interactive cascade delete is capped at
              5,000 rows for safety—use the SQL Query tab for larger bulk deletions.
            </div>
          ) : null}

          <div
            style={{
              border: '1px solid var(--sq-border)',
              borderRadius: 'var(--sq-radius-md)',
              overflow: 'auto',
              maxHeight: 260,
            }}
          >
            <table className="sq-grid-table" style={{ width: '100%' }}>
              <thead className="sq-grid-thead">
                <tr>
                  <th className="sq-grid-th" scope="col">
                    Table
                  </th>
                  <th className="sq-grid-th" scope="col">
                    Relationship
                  </th>
                  <th className="sq-grid-th" scope="col">
                    ON DELETE
                  </th>
                  <th className="sq-grid-th" scope="col" style={{ textAlign: 'right' }}>
                    Matching Rows
                  </th>
                </tr>
              </thead>
              <tbody>
                {analysis.groups.map((grp) => (
                  <tr key={`${grp.tableName}-${grp.viaRelationship}`} className="sq-grid-tr">
                    <td className="sq-grid-td" style={{ fontWeight: 600 }}>
                      {grp.tableName}
                    </td>
                    <td
                      className="sq-grid-td"
                      style={{ fontFamily: 'var(--vscode-editor-font-family)', fontSize: 11 }}
                    >
                      {grp.viaRelationship}
                    </td>
                    <td className="sq-grid-td">
                      <span className="sq-badge">
                        {grp.blocksDelete
                          ? `${grp.onDeleteAction} (Blocks)`
                          : grp.onDeleteAction}
                      </span>
                    </td>
                    <td className="sq-grid-td" style={{ textAlign: 'right' }}>
                      {grp.rowCount.toLocaleString()}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <p style={{ margin: 0, fontSize: 12, color: 'var(--sq-muted)' }}>
            {autoCommit
              ? 'Auto-Commit is ON: choosing to delete will execute immediately inside one atomic transaction.'
              : 'Changes will be staged in leaf-first order so you can review Preview SQL before committing.'}
          </p>
        </div>

        <div className="sq-panel-footer" style={{ flexWrap: 'wrap' }}>
          <button type="button" className="sq-btn ghost" onClick={onCancel}>
            Cancel
          </button>
          <button type="button" className="sq-btn" onClick={onDeleteSelectedOnly}>
            Delete Selected Only ({analysis.targetCount})
          </button>
          <button
            type="button"
            className="sq-btn danger"
            disabled={analysis.truncated || analysis.totalAssociatedDeletes === 0}
            onClick={onDeleteWithAssociated}
          >
            Delete with Associated Records ({explicitDeleteCount.toLocaleString()} explicit
            {analysis.totalAssociatedDeletes > explicitDeleteCount - analysis.targetCount
              ? ' + cascaded'
              : ''}
            )
          </button>
        </div>
      </div>
    </div>
  );
};
