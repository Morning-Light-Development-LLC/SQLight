// SPDX-License-Identifier: AGPL-3.0-or-later
import path from 'node:path';
import * as vscode from 'vscode';
import { ConnectionManager } from './connectionManager';
import { SqlightCustomEditorProvider } from './customEditorProvider';
import { SecretManager } from './secretManager';
import { type ExplorerNode, SqlightSidebarProvider } from './sidebarProvider';
import { SqlFileRunner } from './sqlFileRunner';

/**
 * Extension entrypoint: registers the SQLight Custom Editor, Sidebar Explorer,
 * native `.sql` file runner, and all user commands.
 */
export function activate(context: vscode.ExtensionContext): void {
  const secretManager = new SecretManager(context.secrets);
  const connectionManager = new ConnectionManager(context.extensionUri, secretManager);
  const customEditorProvider = new SqlightCustomEditorProvider(
    context.extensionUri,
    connectionManager,
    secretManager
  );
  const sidebarProvider = new SqlightSidebarProvider(context.extensionUri, connectionManager);
  const sqlFileRunner = new SqlFileRunner(connectionManager);

  context.subscriptions.push(
    connectionManager,
    sqlFileRunner,
    vscode.window.registerCustomEditorProvider(
      SqlightCustomEditorProvider.viewType,
      customEditorProvider,
      {
        webviewOptions: { retainContextWhenHidden: true },
        supportsMultipleEditorsPerDocument: false,
      }
    ),
    vscode.window.registerTreeDataProvider('sqlight.explorer', sidebarProvider),
    vscode.languages.registerCodeLensProvider(
      [{ language: 'sql' }, { language: 'sqlite' }],
      sqlFileRunner
    ),

    vscode.commands.registerCommand('sqlight.openDatabase', async () => {
      const picked = await vscode.window.showOpenDialog({
        canSelectMany: false,
        filters: {
          'SQLite Databases': ['sqlite', 'sqlite3', 'db', 'db3', 's3db', 'sl3'],
          'All Files': ['*'],
        },
      });
      if (!picked || picked.length === 0) {
        return;
      }
      await customEditorProvider.revealDatabase(picked[0]);
    }),

    vscode.commands.registerCommand('sqlight.refreshExplorer', async () => {
      for (const session of connectionManager.getAllSessions()) {
        if (!session.locked) {
          try {
            await connectionManager.refreshSchema(session.filePath);
          } catch {
            // Keep refreshing remaining sessions
          }
        }
      }
      sidebarProvider.refresh();
    }),

    vscode.commands.registerCommand('sqlight.openTable', async (node?: ExplorerNode) => {
      if (!node) {
        return;
      }
      if (node.kind === 'table') {
        await customEditorProvider.revealDatabase(node.session.uri, {
          tab: 'data',
          tableName: node.table.name,
        });
      } else if (node.kind === 'database') {
        await customEditorProvider.revealDatabase(node.session.uri);
      }
    }),

    vscode.commands.registerCommand('sqlight.openErDiagram', async (node?: ExplorerNode) => {
      const uri = node && 'session' in node ? node.session.uri : connectionManager.getActiveSession()?.uri;
      if (!uri) {
        vscode.window.showInformationMessage('Open a SQLite database first to view its relationship diagram.');
        return;
      }
      await customEditorProvider.revealDatabase(uri, { tab: 'relationships' });
    }),

    vscode.commands.registerCommand('sqlight.openSqlConsole', async (node?: ExplorerNode) => {
      const uri = node && 'session' in node ? node.session.uri : connectionManager.getActiveSession()?.uri;
      if (!uri) {
        vscode.window.showInformationMessage('Open a SQLite database first to open the SQL console.');
        return;
      }
      await customEditorProvider.revealDatabase(uri, { tab: 'sql' });
    }),

    vscode.commands.registerCommand('sqlight.closeDatabase', async (node?: ExplorerNode) => {
      if (node && node.kind === 'database') {
        await connectionManager.close(node.session.filePath);
      }
    }),

    vscode.commands.registerCommand('sqlight.forgetPassphrase', async (node?: ExplorerNode) => {
      const targetPath =
        node && 'session' in node
          ? node.session.filePath
          : connectionManager.getActiveSession()?.filePath;
      if (!targetPath) {
        return;
      }
      await secretManager.forget(targetPath);
      vscode.window.showInformationMessage(
        `Removed saved passphrase for ${path.basename(targetPath)} from OS Keychain.`
      );
    }),

    vscode.commands.registerCommand('sqlight.selectActiveDatabase', async () => {
      await sqlFileRunner.selectActiveDatabase();
    }),

    vscode.commands.registerCommand('sqlight.runSqlFile', async () => {
      await sqlFileRunner.runFromActiveEditor(false);
    }),

    vscode.commands.registerCommand('sqlight.runSqlSelection', async () => {
      await sqlFileRunner.runFromActiveEditor(true);
    }),

    vscode.commands.registerCommand('sqlight.copyIdentifier', async (node?: ExplorerNode) => {
      if (!node) {
        return;
      }
      const name =
        node.kind === 'table'
          ? node.table.name
          : node.kind === 'column'
          ? node.column.name
          : null;
      if (name) {
        await vscode.env.clipboard.writeText(name);
      }
    })
  );
}

export function deactivate(): void {
  // Subscriptions handle worker teardown via ConnectionManager.dispose().
}
