// SPDX-License-Identifier: AGPL-3.0-or-later
import path from 'node:path';
import * as vscode from 'vscode';
import { mapSqliteError } from '../database/dbEngine';
import { getExtensionSettings } from './settings';
import type { ConnectionManager, DatabaseSession } from './connectionManager';
import type { CellValue, QueryResult } from '../shared/types';

/**
 * Provides native VS Code `.sql` / `.sqlite` editor support:
 * - Status Bar indicator & switcher for the active SQLight database
 * - CodeLens action (`▶ Run SQL against <db>`)
 * - Accessible, VS Code-themed Query Results Webview panel
 */
export class SqlFileRunner implements vscode.CodeLensProvider, vscode.Disposable {
  private readonly statusBarItem: vscode.StatusBarItem;
  private resultsPanel: vscode.WebviewPanel | null = null;
  private readonly disposables: vscode.Disposable[] = [];
  private readonly onDidChangeCodeLensesEmitter = new vscode.EventEmitter<void>();
  readonly onDidChangeCodeLenses = this.onDidChangeCodeLensesEmitter.event;

  constructor(private readonly connectionManager: ConnectionManager) {
    this.statusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
    this.statusBarItem.command = 'sqlight.selectActiveDatabase';
    this.statusBarItem.tooltip = 'Select active SQLite database for SQLight queries';
    this.disposables.push(this.statusBarItem);

    this.disposables.push(
      this.connectionManager.onDidChange(() => {
        this.updateStatusBar();
        this.onDidChangeCodeLensesEmitter.fire();
      }),
      vscode.window.onDidChangeActiveTextEditor(() => this.updateStatusBar())
    );

    this.updateStatusBar();
  }

  private updateStatusBar(): void {
    const editor = vscode.window.activeTextEditor;
    const isSqlDoc =
      editor && (editor.document.languageId === 'sql' || editor.document.languageId === 'sqlite');
    const active = this.connectionManager.getActiveSession();

    if (!isSqlDoc && !active) {
      this.statusBarItem.hide();
      return;
    }

    this.statusBarItem.text = active
      ? `$(database) SQLight: ${path.basename(active.filePath)}`
      : '$(database) SQLight: Select DB';
    this.statusBarItem.show();
  }

  provideCodeLenses(document: vscode.TextDocument): vscode.CodeLens[] {
    if (document.getText().trim().length === 0) {
      return [];
    }
    const active = this.connectionManager.getActiveSession();
    const targetLabel = active ? path.basename(active.filePath) : 'Select Database';
    const topRange = new vscode.Range(0, 0, 0, 0);

    return [
      new vscode.CodeLens(topRange, {
        title: `$(play) Run SQL against ${targetLabel}`,
        command: 'sqlight.runSqlFile',
        tooltip: 'Execute this SQL document against the active SQLight database',
      }),
      new vscode.CodeLens(topRange, {
        title: '$(database) Switch Database',
        command: 'sqlight.selectActiveDatabase',
        tooltip: 'Choose which SQLite database to run queries against',
      }),
    ];
  }

  async selectActiveDatabase(): Promise<DatabaseSession | undefined> {
    const openSessions = this.connectionManager.getAllSessions();
    const workspaceFiles = await vscode.workspace.findFiles(
      '**/*.{sqlite,sqlite3,db,db3,s3db,sl3}',
      '**/node_modules/**',
      50
    );

    interface DbPickItem extends vscode.QuickPickItem {
      uri?: vscode.Uri;
      browse?: boolean;
    }

    const seen = new Set<string>();
    const items: DbPickItem[] = [];

    for (const s of openSessions) {
      seen.add(s.filePath);
      items.push({
        label: `$(database) ${path.basename(s.filePath)}`,
        description: s.locked ? 'Open (Locked)' : 'Open',
        detail: s.filePath,
        uri: s.uri,
      });
    }

    for (const uri of workspaceFiles) {
      const resolved = path.resolve(uri.fsPath);
      if (seen.has(resolved)) {
        continue;
      }
      items.push({
        label: `$(file) ${path.basename(resolved)}`,
        description: 'Workspace file',
        detail: resolved,
        uri,
      });
    }

    items.push({
      label: '$(folder-opened) Browse for SQLite database...',
      browse: true,
    });

    const picked = await vscode.window.showQuickPick(items, {
      placeHolder: 'Select SQLite database to execute queries against',
    });
    if (!picked) {
      return undefined;
    }

    let targetUri = picked.uri;
    if (picked.browse) {
      const chosen = await vscode.window.showOpenDialog({
        canSelectMany: false,
        filters: { 'SQLite Databases': ['sqlite', 'sqlite3', 'db', 'db3', 's3db', 'sl3'], 'All Files': ['*'] },
      });
      if (!chosen || chosen.length === 0) {
        return undefined;
      }
      targetUri = chosen[0];
    }

    if (!targetUri) {
      return undefined;
    }

    const session = await this.connectionManager.openOrGet(targetUri);
    this.connectionManager.setActiveDatabase(session.filePath);
    return session;
  }

  async runFromActiveEditor(selectionOnly: boolean): Promise<void> {
    if (!vscode.workspace.isTrusted) {
      const action = await vscode.window.showWarningMessage(
        'SQLight disables running .sql files in Restricted Mode (untrusted workspace) to protect your databases and filesystem.',
        'Manage Workspace Trust'
      );
      if (action === 'Manage Workspace Trust') {
        await vscode.commands.executeCommand('workbench.trust.manage');
      }
      return;
    }

    const editor = vscode.window.activeTextEditor;
    if (!editor) {
      vscode.window.showWarningMessage('Open a .sql file first to run a query.');
      return;
    }

    const sql =
      selectionOnly && !editor.selection.isEmpty
        ? editor.document.getText(editor.selection)
        : editor.document.getText();

    if (!sql.trim()) {
      vscode.window.showWarningMessage('No SQL query text to execute.');
      return;
    }

    let session = this.connectionManager.getActiveSession();
    if (!session) {
      session = await this.selectActiveDatabase();
      if (!session) {
        return;
      }
    }

    if (session.locked) {
      vscode.window.showWarningMessage(
        `Database "${path.basename(session.filePath)}" is encrypted and locked. Open it in SQLight first to unlock.`
      );
      await vscode.commands.executeCommand('vscode.openWith', session.uri, 'sqlight.databaseEditor');
      return;
    }

    const settings = getExtensionSettings();
    const targetSession = session;
    try {
      const result = await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: `Running SQL against ${path.basename(targetSession.filePath)}…`,
          cancellable: true,
        },
        (_progress, token) => {
          const cancelSub = token.onCancellationRequested(() => {
            void this.connectionManager.cancelActiveQuery(targetSession.filePath);
          });
          return targetSession.client
            .executeQuery(sql, settings.maxQueryRows, 0)
            .finally(() => cancelSub.dispose());
        }
      );
      if (result.schemaChanged) {
        await this.connectionManager.refreshSchema(targetSession.filePath);
      }
      this.showResultsPanel(path.basename(targetSession.filePath), result, null);
    } catch (err) {
      const mapped = mapSqliteError(err);
      this.showResultsPanel(path.basename(targetSession.filePath), null, mapped.message);
    }
  }

  private showResultsPanel(dbName: string, result: QueryResult | null, errorMsg: string | null): void {
    if (!this.resultsPanel) {
      this.resultsPanel = vscode.window.createWebviewPanel(
        'sqlight.queryResults',
        `SQLight Results: ${dbName}`,
        { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true },
        { enableScripts: false }
      );
      this.resultsPanel.onDidDispose(() => {
        this.resultsPanel = null;
      });
    } else {
      this.resultsPanel.title = `SQLight Results: ${dbName}`;
      this.resultsPanel.reveal(vscode.ViewColumn.Beside, true);
    }

    this.resultsPanel.webview.html = renderResultsHtml(dbName, result, errorMsg);
  }

  dispose(): void {
    this.resultsPanel?.dispose();
    this.onDidChangeCodeLensesEmitter.dispose();
    for (const d of this.disposables) {
      d.dispose();
    }
  }
}

const MAX_STATIC_HTML_ROWS = 2000;

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatCellHtml(cell: CellValue): string {
  switch (cell.kind) {
    case 'null':
      return '<span class="null-val">NULL</span>';
    case 'integer':
      return escapeHtml(cell.value);
    case 'real':
      return escapeHtml(String(cell.value));
    case 'text':
      return escapeHtml(cell.truncated ? `${cell.value}…` : cell.value);
    case 'blob':
      return `<span class="blob-val">[BLOB ${cell.byteLength} B]</span>`;
  }
}

function renderResultsHtml(
  dbName: string,
  result: QueryResult | null,
  errorMsg: string | null
): string {
  let bodyContent = '';
  if (errorMsg) {
    bodyContent = `<div class="alert error" role="alert"><strong>Query Error:</strong> ${escapeHtml(errorMsg)}</div>`;
  } else if (result) {
    const displayRows = result.rows.slice(0, MAX_STATIC_HTML_ROWS);
    const htmlCapped = result.rows.length > MAX_STATIC_HTML_ROWS;
    const summary =
      result.columns.length > 0
        ? `${result.rows.length}${result.hasMore ? '+' : ''} rows returned in ${result.durationMs} ms${
            htmlCapped
              ? ` (showing first ${MAX_STATIC_HTML_ROWS.toLocaleString()} rows; use the virtualized SQL Query tab for larger results)`
              : ''
          }`
        : `Query succeeded (${result.rowsAffected} rows affected) in ${result.durationMs} ms`;
    const headers = result.columns.map((c) => `<th scope="col">${escapeHtml(c)}</th>`).join('');
    const rowsHtml = displayRows
      .map(
        (row) =>
          `<tr>${row.map((cell) => `<td>${formatCellHtml(cell)}</td>`).join('')}</tr>`
      )
      .join('');

    bodyContent = `
      <div class="summary" role="status" aria-live="polite">${escapeHtml(summary)}</div>
      ${
        result.columns.length > 0
          ? `<div class="table-wrap"><table role="grid"><thead><tr>${headers}</tr></thead><tbody>${rowsHtml}</tbody></table></div>`
          : '<p class="muted">No result rows returned.</p>'
      }
    `;
  }

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline';" />
  <title>SQLight Results</title>
  <style>
    body {
      font-family: var(--vscode-font-family);
      font-size: var(--vscode-font-size);
      color: var(--vscode-editor-foreground);
      background: var(--vscode-editor-background);
      margin: 0;
      padding: 12px 16px;
    }
    h1 {
      font-size: 13px;
      font-weight: 600;
      margin: 0 0 8px 0;
    }
    .summary {
      font-size: 12px;
      color: var(--vscode-descriptionForeground);
      margin-bottom: 10px;
    }
    .alert.error {
      border: 1px solid var(--vscode-inputValidation-errorBorder, var(--vscode-errorForeground));
      background: var(--vscode-inputValidation-errorBackground, transparent);
      color: var(--vscode-errorForeground);
      padding: 10px 12px;
      border-radius: 4px;
    }
    .table-wrap {
      overflow: auto;
      border: 1px solid var(--vscode-panel-border);
      border-radius: 4px;
      max-height: calc(100vh - 96px);
    }
    table {
      width: 100%;
      border-collapse: collapse;
      font-family: var(--vscode-editor-font-family);
      font-size: var(--vscode-editor-font-size);
    }
    th, td {
      text-align: left;
      padding: 6px 10px;
      border-bottom: 1px solid var(--vscode-panel-border);
      border-right: 1px solid var(--vscode-panel-border);
      white-space: nowrap;
      max-width: 360px;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    th {
      position: sticky;
      top: 0;
      background: var(--vscode-editorWidget-background);
      font-weight: 600;
    }
    tr:hover td {
      background: var(--vscode-list-hoverBackground);
    }
    .null-val, .blob-val, .muted {
      color: var(--vscode-descriptionForeground);
      font-style: italic;
    }
  </style>
</head>
<body>
  <h1>SQLight Results — ${escapeHtml(dbName)}</h1>
  ${bodyContent}
</body>
</html>`;
}
