// SPDX-License-Identifier: AGPL-3.0-or-later
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { EditorState } from '@codemirror/state';
import { EditorView, keymap, lineNumbers, highlightActiveLine, placeholder } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { sql, SQLite } from '@codemirror/lang-sql';
import { HighlightStyle, syntaxHighlighting, bracketMatching } from '@codemirror/language';
import { autocompletion, completionKeymap } from '@codemirror/autocomplete';
import { tags } from '@lezer/highlight';
import { useVirtualizer } from '@tanstack/react-virtual';
import type { CellValue, DatabaseSchema, QueryResult } from '../../shared/types';

interface SqlConsoleProps {
  readonly schema: DatabaseSchema;
  readonly initialSql: string;
  readonly running: boolean;
  readonly result: QueryResult | null;
  readonly error: string | null;
  readonly historyItems: readonly string[];
  readonly onRunQuery: (sqlText: string) => void;
  readonly onExplainQuery: (sqlText: string) => void;
  readonly onCancelQuery: () => void;
  readonly onExportResult: (format: 'csv' | 'json') => void;
}

/**
 * CodeMirror 6 theme wired strictly to VS Code CSS tokens so editor chrome and SQLite
 * syntax highlighting automatically adapt to Light, Dark, and High Contrast VS Code themes.
 */
const vscodeEditorTheme = EditorView.theme({
  '&': {
    backgroundColor: 'var(--vscode-editor-background)',
    color: 'var(--vscode-editor-foreground)',
    fontFamily: 'var(--vscode-editor-font-family)',
    fontSize: 'var(--vscode-editor-font-size, 13px)',
    minHeight: '150px',
  },
  '.cm-content': {
    caretColor: 'var(--vscode-editorCursor-foreground, var(--vscode-editor-foreground))',
    padding: '8px 0',
  },
  '.cm-cursor, .cm-dropCursor': {
    borderLeftColor: 'var(--vscode-editorCursor-foreground, var(--vscode-editor-foreground))',
  },
  '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection': {
    backgroundColor: 'var(--vscode-editor-selectionBackground)',
  },
  '.cm-activeLine': {
    backgroundColor: 'var(--vscode-editor-lineHighlightBackground, transparent)',
  },
  '.cm-gutters': {
    backgroundColor: 'var(--vscode-editorGutter-background, var(--vscode-editor-background))',
    color: 'var(--vscode-editorLineNumber-foreground)',
    borderRight: '1px solid var(--vscode-panel-border)',
  },
  '.cm-activeLineGutter': {
    color: 'var(--vscode-editorLineNumber-activeForeground)',
    backgroundColor: 'transparent',
  },
  '.cm-tooltip': {
    backgroundColor: 'var(--vscode-editorSuggestWidget-background, var(--vscode-editorWidget-background))',
    color: 'var(--vscode-editorSuggestWidget-foreground, var(--vscode-editor-foreground))',
    border: '1px solid var(--vscode-editorSuggestWidget-border, var(--vscode-panel-border))',
  },
  '.cm-tooltip-autocomplete > ul > li[aria-selected]': {
    backgroundColor: 'var(--vscode-editorSuggestWidget-selectedBackground, var(--vscode-list-activeSelectionBackground))',
    color: 'var(--vscode-editorSuggestWidget-selectedForeground, var(--vscode-list-activeSelectionForeground))',
  },
});

const vscodeSqlHighlightStyle = HighlightStyle.define([
  {
    tag: [tags.keyword, tags.operatorKeyword],
    color: 'var(--vscode-symbolIcon-keywordForeground, var(--vscode-charts-blue, var(--vscode-textLink-foreground)))',
    fontWeight: '600',
  },
  {
    tag: [tags.typeName, tags.standard(tags.name)],
    color: 'var(--vscode-symbolIcon-classForeground, var(--vscode-charts-orange))',
  },
  {
    tag: [tags.string, tags.special(tags.string)],
    color: 'var(--vscode-charts-green, var(--vscode-gitDecoration-addedResourceForeground))',
  },
  {
    tag: [tags.number, tags.bool, tags.null],
    color: 'var(--vscode-symbolIcon-numberForeground, var(--vscode-charts-purple))',
  },
  {
    tag: [tags.comment, tags.lineComment, tags.blockComment],
    color: 'var(--vscode-descriptionForeground)',
    fontStyle: 'italic',
  },
  {
    tag: [tags.function(tags.variableName), tags.function(tags.propertyName)],
    color: 'var(--vscode-symbolIcon-functionForeground, var(--vscode-charts-yellow))',
  },
  {
    tag: [tags.operator, tags.punctuation],
    color: 'var(--vscode-editor-foreground)',
  },
]);

function formatResultCell(cell: CellValue): string {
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
      return `[BLOB ${cell.byteLength} B]`;
  }
}

/**
 * Embedded SQLite Query Console with CodeMirror 6 syntax highlighting,
 * live table/column autocomplete, execution plan viewer, cancellation, and virtualized results.
 */
export const SqlConsole: React.FC<SqlConsoleProps> = ({
  schema,
  initialSql,
  running,
  result,
  error,
  historyItems,
  onRunQuery,
  onExplainQuery,
  onCancelQuery,
  onExportResult,
}) => {
  const editorContainerRef = useRef<HTMLDivElement | null>(null);
  const editorViewRef = useRef<EditorView | null>(null);
  const resultScrollRef = useRef<HTMLDivElement | null>(null);
  const [sqlText, setSqlText] = useState(initialSql);
  const runRef = useRef(onRunQuery);
  runRef.current = onRunQuery;

  // Build schema dictionary for CodeMirror SQLite autocomplete (prototype-safe)
  const completionSchema = useMemo(() => {
    const dict: Record<string, string[]> = Object.create(null);
    for (const t of [...schema.tables, ...schema.views]) {
      dict[t.name] = t.columns.map((c) => c.name);
    }
    return dict;
  }, [schema.tables, schema.views]);

  useEffect(() => {
    const container = editorContainerRef.current;
    if (!container) {
      return;
    }

    const runShortcut = keymap.of([
      {
        key: 'Mod-Enter',
        run: (view) => {
          const sel = view.state.selection.main;
          const text = sel.empty
            ? view.state.doc.toString()
            : view.state.sliceDoc(sel.from, sel.to);
          runRef.current(text);
          return true;
        },
      },
    ]);

    const state = EditorState.create({
      doc: sqlText,
      extensions: [
        lineNumbers(),
        highlightActiveLine(),
        history(),
        bracketMatching(),
        autocompletion(),
        sql({ dialect: SQLite, schema: completionSchema, upperCaseKeywords: true }),
        syntaxHighlighting(vscodeSqlHighlightStyle),
        vscodeEditorTheme,
        placeholder('-- Write a SQLite query here and press Ctrl+Enter / Cmd+Enter to run...'),
        runShortcut,
        keymap.of([...completionKeymap, ...defaultKeymap, ...historyKeymap]),
        EditorView.contentAttributes.of({
          'aria-label': 'SQLite query editor',
        }),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) {
            setSqlText(update.state.doc.toString());
          }
        }),
      ],
    });

    const view = new EditorView({ state, parent: container });
    editorViewRef.current = view;

    return () => {
      view.destroy();
      editorViewRef.current = null;
    };
    // Re-create editor only when database schema changes for autocomplete updates
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [completionSchema]);

  const getSelectedOrFullSql = (selectionOnly: boolean): string => {
    const view = editorViewRef.current;
    if (!view) {
      return sqlText;
    }
    const sel = view.state.selection.main;
    if (selectionOnly && !sel.empty) {
      return view.state.sliceDoc(sel.from, sel.to);
    }
    return view.state.doc.toString();
  };

  const loadHistoryQuery = (q: string) => {
    setSqlText(q);
    const view = editorViewRef.current;
    if (view) {
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: q },
      });
      view.focus();
    }
  };

  const rows = result?.rows ?? [];
  const rowVirtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => resultScrollRef.current,
    estimateSize: () => 30,
    overscan: 10,
    initialRect: { width: 1200, height: 400 },
  });

  const rawVirtualItems = rowVirtualizer.getVirtualItems();
  const virtualItems =
    rawVirtualItems.length > 0
      ? rawVirtualItems
      : Array.from({ length: Math.min(rows.length, 50) }, (_, index) => ({
          index,
          start: index * 30,
          end: (index + 1) * 30,
        }));
  const paddingTop = rawVirtualItems.length > 0 ? rawVirtualItems[0].start : 0;
  const paddingBottom =
    rawVirtualItems.length > 0
      ? rowVirtualizer.getTotalSize() - rawVirtualItems[rawVirtualItems.length - 1].end
      : 0;

  return (
    <section className="sq-console-wrap" aria-label="SQLite Query Console">
      <div className="sq-toolbar">
        <div className="sq-toolbar-group">
          <button
            type="button"
            className="sq-btn primary"
            disabled={running}
            onClick={() => onRunQuery(getSelectedOrFullSql(false))}
            title="Run query (Ctrl+Enter / Cmd+Enter)"
          >
            ▶ Run All
          </button>
          <button
            type="button"
            className="sq-btn"
            disabled={running}
            onClick={() => onRunQuery(getSelectedOrFullSql(true))}
          >
            ▶ Run Selection
          </button>
          <button
            type="button"
            className="sq-btn ghost"
            disabled={running}
            onClick={() => onExplainQuery(getSelectedOrFullSql(true))}
          >
            Explain Plan
          </button>
          {running ? (
            <button type="button" className="sq-btn danger" onClick={onCancelQuery}>
              ■ Cancel Query
            </button>
          ) : null}
        </div>

        <div className="sq-toolbar-group">
          {historyItems.length > 0 ? (
            <select
              className="sq-select"
              aria-label="Recent query history"
              defaultValue=""
              onChange={(e) => {
                if (e.target.value) {
                  loadHistoryQuery(e.target.value);
                  e.target.value = '';
                }
              }}
            >
              <option value="">History ({historyItems.length})</option>
              {historyItems.map((item, idx) => (
                <option key={idx} value={item}>
                  {item.replace(/\s+/g, ' ').slice(0, 72)}
                </option>
              ))}
            </select>
          ) : null}
          <button
            type="button"
            className="sq-btn ghost"
            disabled={!result || result.columns.length === 0}
            onClick={() => onExportResult('csv')}
          >
            Export CSV
          </button>
          <button
            type="button"
            className="sq-btn ghost"
            disabled={!result || result.columns.length === 0}
            onClick={() => onExportResult('json')}
          >
            Export JSON
          </button>
        </div>
      </div>

      {/* CodeMirror 6 SQLite Editor */}
      <div className="sq-editor-pane" ref={editorContainerRef} />

      {/* Error or Status Banner */}
      {error ? (
        <div className="sq-alert error" role="alert">
          {error}
        </div>
      ) : null}

      {result ? (
        <div
          className="sq-toolbar"
          style={{ background: 'var(--sq-widget-bg)', fontSize: 12 }}
          role="status"
          aria-live="polite"
        >
          <span>
            {result.columns.length > 0
              ? `${result.rows.length}${result.hasMore ? '+' : ''} rows returned`
              : `${result.rowsAffected} row(s) affected`}
            {result.lastInsertRowid ? ` · last_insert_rowid = ${result.lastInsertRowid}` : ''}
            {` · ${result.durationMs} ms`}
          </span>
          {result.hasMore ? (
            <span className="sq-badge">Result capped at page limit (add LIMIT/OFFSET to paginate)</span>
          ) : null}
        </div>
      ) : null}

      {/* Virtualized Results Grid */}
      <div className="sq-grid-container" ref={resultScrollRef}>
        {running ? (
          <div className="sq-empty" role="status">
            Executing SQLite query…
          </div>
        ) : !result ? (
          <div className="sq-empty">
            <span>Write a SQLite query above and press Ctrl+Enter (Cmd+Enter on macOS) to run.</span>
          </div>
        ) : result.columns.length === 0 ? (
          <div className="sq-empty">
            <strong>Statement completed</strong>
            <span style={{ fontSize: 12 }}>
              {result.rowsAffected} row(s) affected in {result.durationMs} ms.
            </span>
          </div>
        ) : (
          <table className="sq-grid-table" role="grid" aria-label="SQL query results">
            <thead className="sq-grid-thead">
              <tr role="row">
                {result.columns.map((col, idx) => (
                  <th key={`${col}-${idx}`} className="sq-grid-th" scope="col">
                    {col}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {paddingTop > 0 ? (
                <tr aria-hidden="true">
                  <td colSpan={result.columns.length} style={{ height: paddingTop, padding: 0, border: 'none' }} />
                </tr>
              ) : null}
              {virtualItems.map((vRow) => {
                const row = rows[vRow.index];
                return (
                  <tr key={vRow.index} role="row" className="sq-grid-tr">
                    {row.map((cell, cIdx) => (
                      <td key={cIdx} role="gridcell" className="sq-grid-td">
                        {cell.kind === 'null' ? (
                          <span className="sq-null-pill">NULL</span>
                        ) : (
                          <span className="sq-cell-text" title={formatResultCell(cell)}>
                            {formatResultCell(cell)}
                          </span>
                        )}
                      </td>
                    ))}
                  </tr>
                );
              })}
              {paddingBottom > 0 ? (
                <tr aria-hidden="true">
                  <td colSpan={result.columns.length} style={{ height: paddingBottom, padding: 0, border: 'none' }} />
                </tr>
              ) : null}
            </tbody>
          </table>
        )}
      </div>
    </section>
  );
};
