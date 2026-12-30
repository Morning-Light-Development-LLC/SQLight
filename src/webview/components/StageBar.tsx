// SPDX-License-Identifier: AGPL-3.0-or-later
import React, { useMemo, useState } from 'react';
import { formatStagedOperationsPreview } from '../../shared/sqlIdentifiers';
import type { StagedOperation } from '../../shared/types';

interface StageBarProps {
  readonly operations: readonly StagedOperation[];
  readonly committing: boolean;
  readonly onCommit: () => void;
  readonly onDiscard: () => void;
}

/**
 * Sticky bottom bar summarizing pending CRUD edits, with SQL preview modal,
 * atomic transaction Commit, and Discard actions.
 */
export const StageBar: React.FC<StageBarProps> = ({
  operations,
  committing,
  onCommit,
  onDiscard,
}) => {
  const [showPreview, setShowPreview] = useState(false);

  const counts = useMemo(() => {
    let inserts = 0;
    let updates = 0;
    let deletes = 0;
    for (const op of operations) {
      if (op.kind === 'insert') {
        inserts++;
      } else if (op.kind === 'update') {
        updates++;
      } else {
        deletes++;
      }
    }
    return { inserts, updates, deletes };
  }, [operations]);

  const previewSql = useMemo(() => formatStagedOperationsPreview(operations), [operations]);

  if (operations.length === 0) {
    return null;
  }

  return (
    <>
      <div className="sq-stage-bar" role="region" aria-label="Staged database changes">
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 12 }}>
          <strong>Pending Changes:</strong>
          {counts.inserts > 0 ? <span>+{counts.inserts} insert(s)</span> : null}
          {counts.updates > 0 ? <span>~{counts.updates} update(s)</span> : null}
          {counts.deletes > 0 ? <span>−{counts.deletes} delete(s)</span> : null}
        </div>
        <div className="sq-toolbar-group">
          <button
            type="button"
            className="sq-btn ghost"
            onClick={() => setShowPreview(true)}
            disabled={committing}
          >
            Preview SQL
          </button>
          <button
            type="button"
            className="sq-btn ghost"
            onClick={onDiscard}
            disabled={committing}
          >
            Discard
          </button>
          <button
            type="button"
            className="sq-btn primary"
            onClick={onCommit}
            disabled={committing}
          >
            {committing ? 'Committing…' : 'Commit Changes'}
          </button>
        </div>
      </div>

      {showPreview ? (
        <div
          className="sq-modal-backdrop"
          onClick={(e) => {
            if (e.target === e.currentTarget) {
              setShowPreview(false);
            }
          }}
        >
          <div
            className="sq-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="sql-preview-title"
          >
            <div className="sq-panel-header">
              <h2 id="sql-preview-title" style={{ margin: 0, fontSize: 14 }}>
                Staged Transaction SQL Preview
              </h2>
              <button
                type="button"
                className="sq-btn ghost"
                onClick={() => setShowPreview(false)}
                aria-label="Close SQL preview"
              >
                ✕
              </button>
            </div>
            <div className="sq-panel-body">
              <p style={{ margin: 0, fontSize: 12, color: 'var(--sq-muted)' }}>
                Preview of the atomic transaction that will be executed using parameterized
                statements:
              </p>
              <pre className="sq-code-block">{previewSql}</pre>
            </div>
            <div className="sq-panel-footer">
              <button
                type="button"
                className="sq-btn ghost"
                onClick={() => setShowPreview(false)}
              >
                Close
              </button>
              <button
                type="button"
                className="sq-btn primary"
                disabled={committing}
                onClick={() => {
                  setShowPreview(false);
                  onCommit();
                }}
              >
                Commit Changes
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
};
