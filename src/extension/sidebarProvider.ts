// SPDX-License-Identifier: AGPL-3.0-or-later
import path from 'node:path';
import * as vscode from 'vscode';
import type { ConnectionManager, DatabaseSession } from './connectionManager';
import type { ColumnSchema, IndexSchema, TableSchema, TriggerSchema } from '../shared/types';

export type ExplorerNode =
  | { readonly kind: 'database'; readonly session: DatabaseSession }
  | { readonly kind: 'category'; readonly session: DatabaseSession; readonly category: 'tables' | 'views' }
  | { readonly kind: 'table'; readonly session: DatabaseSession; readonly table: TableSchema }
  | { readonly kind: 'column'; readonly session: DatabaseSession; readonly tableName: string; readonly column: ColumnSchema }
  | { readonly kind: 'indexesGroup'; readonly session: DatabaseSession; readonly table: TableSchema }
  | { readonly kind: 'index'; readonly session: DatabaseSession; readonly index: IndexSchema }
  | { readonly kind: 'triggersGroup'; readonly session: DatabaseSession; readonly table: TableSchema }
  | { readonly kind: 'trigger'; readonly session: DatabaseSession; readonly trigger: TriggerSchema };

/**
 * VS Code Sidebar TreeDataProvider (`sqlight.explorer`) displaying open SQLite databases,
 * tables, views, columns, data types, indexes, and triggers using official Material Symbols
 * `key` filled (Primary Key) and outlined (Foreign Key) icons.
 */
export class SqlightSidebarProvider implements vscode.TreeDataProvider<ExplorerNode> {
  private readonly onDidChangeTreeDataEmitter = new vscode.EventEmitter<ExplorerNode | undefined>();
  readonly onDidChangeTreeData = this.onDidChangeTreeDataEmitter.event;

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly connectionManager: ConnectionManager
  ) {
    this.connectionManager.onDidChange(() => this.refresh());
  }

  refresh(): void {
    this.onDidChangeTreeDataEmitter.fire(undefined);
  }

  private iconPair(name: string): { light: vscode.Uri; dark: vscode.Uri } {
    return {
      light: vscode.Uri.joinPath(this.extensionUri, 'media', 'icons', `${name}-light.svg`),
      dark: vscode.Uri.joinPath(this.extensionUri, 'media', 'icons', `${name}-dark.svg`),
    };
  }

  getTreeItem(node: ExplorerNode): vscode.TreeItem {
    switch (node.kind) {
      case 'database': {
        const name = path.basename(node.session.filePath);
        const item = new vscode.TreeItem(
          name,
          node.session.locked
            ? vscode.TreeItemCollapsibleState.None
            : vscode.TreeItemCollapsibleState.Expanded
        );
        item.contextValue = 'database';
        item.description = node.session.locked
          ? 'Encrypted (Locked)'
          : node.session.schema?.isEncrypted
          ? `Encrypted (${node.session.schema.cipherUsed ?? 'unlocked'})`
          : `${node.session.schema?.tables.length ?? 0} tables`;
        item.tooltip = node.session.filePath;
        item.iconPath = this.iconPair(node.session.locked ? 'lock' : 'database');
        item.command = {
          command: 'sqlight.openTable',
          title: 'Open Database',
          arguments: [node],
        };
        return item;
      }

      case 'category': {
        const count =
          node.category === 'tables'
            ? node.session.schema?.tables.filter((t) => !t.isSystem).length ?? 0
            : node.session.schema?.views.length ?? 0;
        const label = node.category === 'tables' ? 'Tables' : 'Views';
        const item = new vscode.TreeItem(
          label,
          count > 0
            ? vscode.TreeItemCollapsibleState.Expanded
            : vscode.TreeItemCollapsibleState.Collapsed
        );
        item.description = String(count);
        item.iconPath = this.iconPair(node.category === 'tables' ? 'table' : 'view');
        return item;
      }

      case 'table': {
        const item = new vscode.TreeItem(
          node.table.name,
          vscode.TreeItemCollapsibleState.Collapsed
        );
        item.contextValue = node.table.type === 'view' ? 'view' : 'table';
        const colSummary = `${node.table.columns.length} cols`;
        item.description =
          node.table.estimatedRowCount !== null
            ? `~${node.table.estimatedRowCount.toLocaleString()} rows · ${colSummary}`
            : colSummary;
        item.iconPath = this.iconPair(node.table.type === 'view' ? 'view' : 'table');
        item.tooltip = `${node.table.name} (${node.table.type})\n${node.table.columns.length} columns`;
        item.command = {
          command: 'sqlight.openTable',
          title: 'Open Table',
          arguments: [node],
        };
        return item;
      }

      case 'column': {
        const col = node.column;
        const isPk = col.pkPosition > 0;
        const isFk = col.foreignKeys.length > 0;
        const item = new vscode.TreeItem(col.name, vscode.TreeItemCollapsibleState.None);
        item.contextValue = 'column';

        const badges: string[] = [col.type];
        if (isPk) {
          badges.push('PK');
        }
        if (isFk) {
          const fkTargets = col.foreignKeys.map((fk) => `→ ${fk.toTable}.${fk.toColumn}`).join(', ');
          badges.push(`FK ${fkTargets}`);
        }
        if (col.notNull && !isPk) {
          badges.push('NOT NULL');
        }
        item.description = badges.join(' · ');

        // Official Material Symbols `key`: filled for Primary Key, outlined for Foreign Key
        if (isPk) {
          item.iconPath = this.iconPair('keyFilled');
        } else if (isFk) {
          item.iconPath = this.iconPair('keyOutlined');
        } else {
          item.iconPath = this.iconPair('column');
        }

        const tooltipParts = [`${col.name} (${col.type})`];
        if (isPk) {
          tooltipParts.push(`Primary Key (position ${col.pkPosition})`);
        }
        for (const fk of col.foreignKeys) {
          tooltipParts.push(`Foreign Key → ${fk.toTable}.${fk.toColumn} (ON DELETE ${fk.onDelete})`);
        }
        if (col.defaultValue !== null) {
          tooltipParts.push(`Default: ${col.defaultValue}`);
        }
        item.tooltip = tooltipParts.join('\n');
        return item;
      }

      case 'indexesGroup': {
        const item = new vscode.TreeItem('Indexes', vscode.TreeItemCollapsibleState.Collapsed);
        item.description = String(node.table.indexes.length);
        item.iconPath = this.iconPair('index');
        return item;
      }

      case 'index': {
        const item = new vscode.TreeItem(node.index.name, vscode.TreeItemCollapsibleState.None);
        item.description = `${node.index.unique ? 'UNIQUE · ' : ''}(${node.index.columns.join(', ')})`;
        item.iconPath = this.iconPair('index');
        item.tooltip = node.index.sql ?? node.index.name;
        return item;
      }

      case 'triggersGroup': {
        const item = new vscode.TreeItem('Triggers', vscode.TreeItemCollapsibleState.Collapsed);
        item.description = String(node.table.triggers.length);
        item.iconPath = this.iconPair('trigger');
        return item;
      }

      case 'trigger': {
        const item = new vscode.TreeItem(node.trigger.name, vscode.TreeItemCollapsibleState.None);
        item.iconPath = this.iconPair('trigger');
        item.tooltip = node.trigger.sql;
        return item;
      }
    }
  }

  getChildren(element?: ExplorerNode): ExplorerNode[] {
    if (!element) {
      return this.connectionManager
        .getAllSessions()
        .map((session) => ({ kind: 'database', session }));
    }

    switch (element.kind) {
      case 'database': {
        if (element.session.locked || !element.session.schema) {
          return [];
        }
        const nodes: ExplorerNode[] = [
          { kind: 'category', session: element.session, category: 'tables' },
        ];
        if (element.session.schema.views.length > 0) {
          nodes.push({ kind: 'category', session: element.session, category: 'views' });
        }
        return nodes;
      }

      case 'category': {
        const schema = element.session.schema;
        if (!schema) {
          return [];
        }
        const items =
          element.category === 'tables'
            ? schema.tables.filter((t) => !t.isSystem)
            : schema.views;
        return items.map((table) => ({
          kind: 'table',
          session: element.session,
          table,
        }));
      }

      case 'table': {
        const children: ExplorerNode[] = element.table.columns.map((column) => ({
          kind: 'column',
          session: element.session,
          tableName: element.table.name,
          column,
        }));
        if (element.table.indexes.length > 0) {
          children.push({
            kind: 'indexesGroup',
            session: element.session,
            table: element.table,
          });
        }
        if (element.table.triggers.length > 0) {
          children.push({
            kind: 'triggersGroup',
            session: element.session,
            table: element.table,
          });
        }
        return children;
      }

      case 'indexesGroup':
        return element.table.indexes.map((index) => ({
          kind: 'index',
          session: element.session,
          index,
        }));

      case 'triggersGroup':
        return element.table.triggers.map((trigger) => ({
          kind: 'trigger',
          session: element.session,
          trigger,
        }));

      default:
        return [];
    }
  }
}
