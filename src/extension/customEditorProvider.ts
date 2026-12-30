// SPDX-License-Identifier: AGPL-3.0-or-later
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import * as vscode from 'vscode';
import { mapSqliteError, SqlightEngineError } from '../database/dbEngine';
import { escapeCsvCell, sanitizeExportFilename } from '../shared/exportSafety';
import { validateWebviewRequest } from '../shared/ipcValidation';
import { getExtensionSettings } from './settings';
import type { ConnectionManager } from './connectionManager';
import type { SecretManager } from './secretManager';
import type {
  ExtensionPushEvent,
  WebviewEnvelopeRequest,
  WebviewEnvelopeResponse,
  WebviewRequest,
} from '../shared/protocol';
import type { CellValue, WebviewTab } from '../shared/types';

/**
 * Lightweight CustomDocument referencing only the database file URI on disk.
 * Never buffers the `.sqlite` file in memory, enabling arbitrary database sizes.
 */
export class SqliteCustomDocument implements vscode.CustomDocument {
  private hasDirtyChanges = false;
  private readonly onDidDisposeEmitter = new vscode.EventEmitter<void>();
  readonly onDidDispose = this.onDidDisposeEmitter.event;

  constructor(readonly uri: vscode.Uri) {}

  get isDirty(): boolean {
    return this.hasDirtyChanges;
  }

  setDirty(dirty: boolean): void {
    this.hasDirtyChanges = dirty;
  }

  dispose(): void {
    this.onDidDisposeEmitter.fire();
    this.onDidDisposeEmitter.dispose();
  }
}

interface PendingNavigation {
  tab: WebviewTab;
  tableName?: string;
}

/**
 * VS Code CustomEditorProvider for viewing, editing, visualizing, and querying SQLite databases.
 */
export class SqlightCustomEditorProvider
  implements vscode.CustomEditorProvider<SqliteCustomDocument>
{
  public static readonly viewType = 'sqlight.databaseEditor';

  private readonly onDidChangeCustomDocumentEmitter = new vscode.EventEmitter<
    vscode.CustomDocumentContentChangeEvent<SqliteCustomDocument>
  >();
  readonly onDidChangeCustomDocument = this.onDidChangeCustomDocumentEmitter.event;

  private readonly panelsByPath = new Map<string, vscode.WebviewPanel>();
  private readonly pendingNavigationByPath = new Map<string, PendingNavigation>();
  private readonly pendingSaveResolvers = new Map<string, () => void>();

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly connectionManager: ConnectionManager,
    private readonly secretManager: SecretManager
  ) {}

  /**
   * Opens or focuses the Custom Editor for a database and navigates to the requested tab/table.
   */
  async revealDatabase(
    uri: vscode.Uri,
    navigation?: PendingNavigation
  ): Promise<void> {
    const key = path.resolve(uri.fsPath);
    const existingPanel = this.panelsByPath.get(key);
    if (existingPanel) {
      existingPanel.reveal(existingPanel.viewColumn);
      if (navigation) {
        this.postEvent(existingPanel.webview, {
          type: 'navigate',
          tab: navigation.tab,
          tableName: navigation.tableName,
        });
      }
      return;
    }

    if (navigation) {
      this.pendingNavigationByPath.set(key, navigation);
    }
    await vscode.commands.executeCommand('vscode.openWith', uri, SqlightCustomEditorProvider.viewType);
  }

  async openCustomDocument(
    uri: vscode.Uri,
    _openContext: vscode.CustomDocumentOpenContext,
    _token: vscode.CancellationToken
  ): Promise<SqliteCustomDocument> {
    // Open lightweight disk-backed child-process session immediately without reading file into RAM.
    await this.connectionManager.openOrGet(uri);
    const doc = new SqliteCustomDocument(uri);
    const filePath = path.resolve(uri.fsPath);
    doc.onDidDispose(() => {
      // Immediately tear down the isolated child process and session when the editor closes
      // so decrypted handles are never left open in the background.
      void this.connectionManager.close(filePath);
    });
    return doc;
  }

  async resolveCustomEditor(
    document: SqliteCustomDocument,
    webviewPanel: vscode.WebviewPanel,
    _token: vscode.CancellationToken
  ): Promise<void> {
    const filePath = path.resolve(document.uri.fsPath);
    this.panelsByPath.set(filePath, webviewPanel);

    webviewPanel.webview.options = {
      enableScripts: true,
      localResourceRoots: [
        vscode.Uri.joinPath(this.extensionUri, 'dist', 'webview'),
        vscode.Uri.joinPath(this.extensionUri, 'media'),
      ],
    };

    webviewPanel.webview.html = this.buildWebviewHtml(webviewPanel.webview);

    const schemaSub = this.connectionManager.onDidUpdateSchema((evt) => {
      if (evt.filePath === filePath) {
        this.postEvent(webviewPanel.webview, {
          type: 'schemaUpdated',
          schema: evt.schema,
        });
      }
    });

    const lockSub = this.connectionManager.onDidLock((evt) => {
      if (evt.filePath === filePath) {
        this.postEvent(webviewPanel.webview, {
          type: 'locked',
          reason: evt.reason,
        });
      }
    });

    const trustSub = vscode.workspace.onDidGrantWorkspaceTrust(() => {
      const session = this.connectionManager.getSession(filePath);
      this.postEvent(webviewPanel.webview, {
        type: 'trustChanged',
        workspaceTrusted: vscode.workspace.isTrusted,
        readonly: session?.readonly ?? false,
      });
    });

    const themeSub = vscode.window.onDidChangeActiveColorTheme((theme) => {
      this.postEvent(webviewPanel.webview, {
        type: 'themeChanged',
        kind: mapColorThemeKind(theme.kind),
      });
    });

    const msgSub = webviewPanel.webview.onDidReceiveMessage(
      async (envelope: WebviewEnvelopeRequest) => {
        if (!envelope || typeof envelope.requestId !== 'string' || !envelope.request) {
          return;
        }
        try {
          const validatedRequest = validateWebviewRequest(envelope.request);
          const data = await this.handleWebviewRequest(document, webviewPanel, validatedRequest);
          const response: WebviewEnvelopeResponse = {
            type: 'response',
            requestId: envelope.requestId,
            ok: true,
            data,
          };
          await webviewPanel.webview.postMessage(response);
        } catch (err) {
          const mapped =
            err instanceof Error && err.message.startsWith('Invalid IPC request:')
              ? new SqlightEngineError('VALIDATION_ERROR', err.message)
              : mapSqliteError(err);
          const response: WebviewEnvelopeResponse = {
            type: 'response',
            requestId: envelope.requestId,
            ok: false,
            error: mapped.toPayload(),
          };
          await webviewPanel.webview.postMessage(response);
        }
      }
    );

    webviewPanel.onDidChangeViewState((e) => {
      if (e.webviewPanel.active) {
        this.connectionManager.setActiveDatabase(filePath);
      }
    });

    webviewPanel.onDidDispose(() => {
      if (this.panelsByPath.get(filePath) === webviewPanel) {
        this.panelsByPath.delete(filePath);
      }
      schemaSub.dispose();
      lockSub.dispose();
      trustSub.dispose();
      themeSub.dispose();
      msgSub.dispose();
    });
  }

  async saveCustomDocument(
    document: SqliteCustomDocument,
    _cancellation: vscode.CancellationToken
  ): Promise<void> {
    const filePath = path.resolve(document.uri.fsPath);
    const panel = this.panelsByPath.get(filePath);
    if (!panel || !document.isDirty) {
      return;
    }

    await new Promise<void>((resolve) => {
      const timeout = setTimeout(() => {
        this.pendingSaveResolvers.delete(filePath);
        resolve();
      }, 15000);

      this.pendingSaveResolvers.set(filePath, () => {
        clearTimeout(timeout);
        this.pendingSaveResolvers.delete(filePath);
        resolve();
      });

      this.postEvent(panel.webview, { type: 'commitRequested' });
    });
  }

  async saveCustomDocumentAs(
    document: SqliteCustomDocument,
    destination: vscode.Uri,
    _cancellation: vscode.CancellationToken
  ): Promise<void> {
    const session = this.connectionManager.getSession(document.uri.fsPath);
    if (!session || session.locked) {
      throw new Error('Unlock the database before saving a copy.');
    }
    // Streaming SQLite Online Backup API — handles arbitrary database sizes without RAM buffering.
    await session.client.backupTo(destination.fsPath);
  }

  async revertCustomDocument(
    document: SqliteCustomDocument,
    _cancellation: vscode.CancellationToken
  ): Promise<void> {
    const filePath = path.resolve(document.uri.fsPath);
    document.setDirty(false);
    const panel = this.panelsByPath.get(filePath);
    if (panel) {
      this.postEvent(panel.webview, { type: 'revertRequested' });
    }
  }

  async backupCustomDocument(
    document: SqliteCustomDocument,
    context: vscode.CustomDocumentBackupContext,
    _cancellation: vscode.CancellationToken
  ): Promise<vscode.CustomDocumentBackup> {
    // Staged edits live in the Webview session; avoid duplicating multi-GB DB files on backup.
    return {
      id: context.destination.toString(),
      delete: () => {
        // Nothing to clean up on disk
      },
    };
  }

  private async confirmPlaintextExportIfEncrypted(isEncrypted: boolean): Promise<boolean> {
    if (!isEncrypted) {
      return true;
    }
    const choice = await vscode.window.showWarningMessage(
      'This database is encrypted. Exported files will be written to disk as unencrypted plaintext (owner-only permissions). Continue?',
      { modal: true },
      'Export Plaintext'
    );
    return choice === 'Export Plaintext';
  }

  private async handleWebviewRequest(
    document: SqliteCustomDocument,
    webviewPanel: vscode.WebviewPanel,
    req: WebviewRequest
  ): Promise<unknown> {
    const filePath = path.resolve(document.uri.fsPath);
    const session = await this.connectionManager.openOrGet(document.uri);

    switch (req.type) {
      case 'ready': {
        const pendingNav = this.pendingNavigationByPath.get(filePath);
        this.pendingNavigationByPath.delete(filePath);
        const hasSavedPassphrase = await this.secretManager.has(filePath);
        const initEvent: ExtensionPushEvent = {
          type: 'init',
          fileName: path.basename(filePath),
          filePath,
          locked: session.locked,
          readonly: session.readonly,
          workspaceTrusted: vscode.workspace.isTrusted,
          hasSavedPassphrase,
          schema: session.schema,
          settings: getExtensionSettings(),
          initialTab: pendingNav?.tab,
          initialTable: pendingNav?.tableName ?? null,
        };
        this.postEvent(webviewPanel.webview, initEvent);
        return { initialized: true };
      }

      case 'unlock': {
        const schema = await this.connectionManager.unlock(
          filePath,
          req.config,
          req.rememberInKeychain
        );
        return { schema, hasSavedPassphrase: await this.secretManager.has(filePath) };
      }

      case 'forgetPassphrase': {
        await this.secretManager.forget(filePath);
        return { forgotten: true };
      }

      case 'getSchema':
        return this.connectionManager.refreshSchema(filePath);

      case 'getTableCount':
        return session.client.getTableCount(req.tableName);

      case 'fetchRows':
        return session.client.fetchRows(req.payload);

      case 'getCellValue':
        return session.client.getCellValue(req.tableName, req.columnName, req.rowId);

      case 'exportCellValue': {
        const isEncrypted = session.schema?.isEncrypted ?? false;
        if (!(await this.confirmPlaintextExportIfEncrypted(isEncrypted))) {
          return { exported: false, byteLength: 0 };
        }
        const safeBase = sanitizeExportFilename(`${req.tableName}_${req.columnName}`, 'cell');
        const defaultPath = path.join(path.dirname(filePath), safeBase);
        const saveUri = await vscode.window.showSaveDialog({
          defaultUri: vscode.Uri.file(defaultPath),
          filters: { 'All Files': ['*'], Text: ['txt', 'json'], Binary: ['bin'] },
        });
        if (!saveUri) {
          return { exported: false, byteLength: 0 };
        }
        const result = await vscode.window.withProgress(
          {
            location: vscode.ProgressLocation.Notification,
            title: `Saving cell "${req.columnName}" to ${path.basename(saveUri.fsPath)}…`,
            cancellable: true,
          },
          (_progress, token) => {
            const cancelSub = token.onCancellationRequested(() => {
              void this.connectionManager.cancelActiveQuery(filePath);
              void fs.unlink(saveUri.fsPath).catch(() => {});
            });
            return session.client
              .exportCellValue({
                tableName: req.tableName,
                columnName: req.columnName,
                rowId: req.rowId,
                destPath: saveUri.fsPath,
              })
              .finally(() => cancelSub.dispose());
          }
        );
        vscode.window.showInformationMessage(
          `Saved ${result.byteLength.toLocaleString()} bytes to ${path.basename(result.destPath)}.`
        );
        return { exported: true, byteLength: result.byteLength };
      }

      case 'lookupForeignKey':
        return session.client.lookupForeignKey(req.payload);

      case 'analyzeDeleteImpact':
        return session.client.analyzeDeleteImpact(req.tableName, req.rowIds);

      case 'applyChanges': {
        if (session.readonly || !vscode.workspace.isTrusted) {
          throw new SqlightEngineError(
            'DATABASE_READONLY',
            'Database is open in Read-Only mode and cannot be modified.'
          );
        }
        const res = await session.client.applyChanges(req.operations);
        document.setDirty(false);
        this.connectionManager.notifySchema(filePath, res.schema);
        const saveResolver = this.pendingSaveResolvers.get(filePath);
        if (saveResolver) {
          saveResolver();
        }
        return res;
      }

      case 'executeQuery': {
        const settings = getExtensionSettings();
        const maxRows = Math.min(req.maxRows ?? settings.maxQueryRows, 50000);
        const offset = req.offset ?? 0;
        const res = await session.client.executeQuery(req.sql, maxRows, offset);
        if (res.schemaChanged) {
          await this.connectionManager.refreshSchema(filePath);
        }
        return res;
      }

      case 'explainQuery':
        return session.client.explainQuery(req.sql);

      case 'cancelQuery': {
        const cancelRes = await this.connectionManager.cancelActiveQuery(filePath);
        return { cancelled: true, locked: cancelRes.locked };
      }

      case 'setForeignKeys': {
        const res = await session.client.setForeignKeys(req.enabled);
        await this.connectionManager.refreshSchema(filePath);
        return res;
      }

      case 'setReadOnly': {
        return this.connectionManager.setReadOnly(filePath, req.readonly);
      }

      case 'exportData': {
        const isEncrypted = session.schema?.isEncrypted ?? false;
        if (!(await this.confirmPlaintextExportIfEncrypted(isEncrypted))) {
          return { exported: false };
        }
        await this.exportRowsToFile(
          path.dirname(filePath),
          req.format,
          req.columns,
          req.rows,
          req.defaultName
        );
        return { exported: true };
      }

      case 'exportTable': {
        const isEncrypted = session.schema?.isEncrypted ?? false;
        if (!(await this.confirmPlaintextExportIfEncrypted(isEncrypted))) {
          return { exported: false, rowCount: 0 };
        }
        const settings = getExtensionSettings();
        const ext = req.format === 'csv' ? 'csv' : 'json';
        const safeBase = sanitizeExportFilename(req.tableName, 'table');
        const defaultPath = path.join(path.dirname(filePath), `${safeBase}.${ext}`);
        const saveUri = await vscode.window.showSaveDialog({
          defaultUri: vscode.Uri.file(defaultPath),
          filters: req.format === 'csv' ? { CSV: ['csv'] } : { JSON: ['json'] },
        });
        if (!saveUri) {
          return { exported: false, rowCount: 0 };
        }
        const result = await vscode.window.withProgress(
          {
            location: vscode.ProgressLocation.Notification,
            title: `Exporting entire "${req.tableName}" table to ${ext.toUpperCase()}…`,
            cancellable: true,
          },
          (_progress, token) => {
            const cancelSub = token.onCancellationRequested(() => {
              void this.connectionManager.cancelActiveQuery(filePath);
              void fs.unlink(saveUri.fsPath).catch(() => {});
            });
            return session.client
              .exportTable({
                tableName: req.tableName,
                destPath: saveUri.fsPath,
                format: req.format,
                sort: req.sort,
                neutralizeFormulas: settings.csvNeutralizeFormulas,
              })
              .finally(() => cancelSub.dispose());
          }
        );
        vscode.window.showInformationMessage(
          `Exported ${result.rowCount.toLocaleString()} rows from "${result.tableName}" to ${path.basename(result.destPath)}.`
        );
        return { exported: true, rowCount: result.rowCount };
      }

      case 'notifyDirtyState': {
        if (req.hasPendingChanges && !document.isDirty) {
          document.setDirty(true);
          this.onDidChangeCustomDocumentEmitter.fire({ document });
        } else if (!req.hasPendingChanges && document.isDirty) {
          document.setDirty(false);
          const saveResolver = this.pendingSaveResolvers.get(filePath);
          if (saveResolver) {
            saveResolver();
          }
        }
        return { dirty: document.isDirty };
      }
    }
  }

  private async exportRowsToFile(
    baseDir: string,
    format: 'csv' | 'json',
    columns: readonly string[],
    rows: readonly (readonly CellValue[])[],
    defaultName: string
  ): Promise<void> {
    const settings = getExtensionSettings();
    const ext = format === 'csv' ? 'csv' : 'json';
    const safeBase = sanitizeExportFilename(defaultName, 'query-export');
    const defaultPath = path.join(baseDir, `${safeBase}.${ext}`);
    const saveUri = await vscode.window.showSaveDialog({
      defaultUri: vscode.Uri.file(defaultPath),
      filters: format === 'csv' ? { CSV: ['csv'] } : { JSON: ['json'] },
    });
    if (!saveUri) {
      return;
    }

    let content: string;
    if (format === 'json') {
      const objects = rows.map((row) => {
        const obj: Record<string, unknown> = Object.create(null);
        columns.forEach((col, i) => {
          obj[col] = cellToPlainJs(row[i]);
        });
        return obj;
      });
      content = JSON.stringify(objects, null, 2);
    } else {
      const neutralize = settings.csvNeutralizeFormulas;
      const headerLine = columns.map((c) => escapeCsvCell(c, neutralize)).join(',');
      const dataLines = rows.map((row) =>
        row
          .map((cell) => {
            if (!cell || cell.kind === 'null') {
              return '';
            }
            if (cell.kind === 'integer' || cell.kind === 'real') {
              return String(cell.value);
            }
            if (cell.kind === 'blob') {
              return `X'${cell.previewHex}'`;
            }
            return escapeCsvCell(cell.value, neutralize);
          })
          .join(',')
      );
      content = [headerLine, ...dataLines].join('\n');
    }

    await fs.writeFile(saveUri.fsPath, content, { encoding: 'utf8', mode: 0o600 });
    vscode.window.showInformationMessage(`Exported ${rows.length} rows to ${path.basename(saveUri.fsPath)}.`);
  }

  private postEvent(webview: vscode.Webview, event: ExtensionPushEvent): void {
    void webview.postMessage(event);
  }

  private buildWebviewHtml(webview: vscode.Webview): string {
    const nonce = crypto.randomBytes(16).toString('hex');
    const scriptUri = webview.asWebviewUri(
      vscode.Uri.joinPath(this.extensionUri, 'dist', 'webview', 'webview.js')
    );
    const styleUri = webview.asWebviewUri(
      vscode.Uri.joinPath(this.extensionUri, 'dist', 'webview', 'webview.css')
    );

    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${webview.cspSource} data:; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}'; font-src ${webview.cspSource};" />
  <title>SQLight Database Viewer</title>
  <link rel="stylesheet" href="${styleUri.toString()}" />
</head>
<body>
  <div id="root"></div>
  <script nonce="${nonce}" src="${scriptUri.toString()}"></script>
</body>
</html>`;
  }
}

function cellToPlainJs(cell: CellValue | undefined): string | number | null {
  if (!cell || cell.kind === 'null') {
    return null;
  }
  switch (cell.kind) {
    case 'integer':
      return cell.value;
    case 'real':
      return cell.value;
    case 'text':
      return cell.value;
    case 'blob':
      return `X'${cell.previewHex}'`;
  }
}

function mapColorThemeKind(
  kind: vscode.ColorThemeKind
): 'light' | 'dark' | 'high-contrast' | 'high-contrast-light' {
  switch (kind) {
    case vscode.ColorThemeKind.Light:
      return 'light';
    case vscode.ColorThemeKind.HighContrast:
      return 'high-contrast';
    case vscode.ColorThemeKind.HighContrastLight:
      return 'high-contrast-light';
    default:
      return 'dark';
  }
}
