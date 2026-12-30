// SPDX-License-Identifier: AGPL-3.0-or-later
import * as vscode from 'vscode';
import type { ExtensionSettings } from '../shared/types';

/**
 * Reads typed `sqlight.*` user settings with safe bounds and Workspace Trust guards.
 */
export function getExtensionSettings(): ExtensionSettings {
  const cfg = vscode.workspace.getConfiguration('sqlight');
  const defaultPageSize = clampInt(cfg.get<number>('defaultPageSize', 100), 10, 5000);
  const maxQueryRows = clampInt(cfg.get<number>('maxQueryRows', 1000), 50, 50000);
  const cacheSizeMB = clampInt(cfg.get<number>('cacheSizeMB', 64), 8, 1024);
  const isTrusted = vscode.workspace.isTrusted;

  return {
    defaultPageSize,
    maxQueryRows,
    enableForeignKeysByDefault: isTrusted
      ? cfg.get<boolean>('enableForeignKeysByDefault', true)
      : true,
    autoCommitByDefault: isTrusted ? cfg.get<boolean>('autoCommitByDefault', false) : false,
    cacheSizeMB,
    csvNeutralizeFormulas: cfg.get<boolean>('csvNeutralizeFormulas', true),
  };
}

function clampInt(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) {
    return min;
  }
  return Math.max(min, Math.min(max, Math.trunc(value)));
}
