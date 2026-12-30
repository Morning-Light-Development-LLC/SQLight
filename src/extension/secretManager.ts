// SPDX-License-Identifier: AGPL-3.0-or-later
import fs from 'node:fs';
import path from 'node:path';
import type * as vscode from 'vscode';
import type { DatabaseEncryptionConfig } from '../shared/types';

const SECRET_PREFIX = 'sqlight.cipher.v1:';
const CASE_INSENSITIVE_FS = process.platform === 'darwin' || process.platform === 'win32';

/**
 * Resolves symlinks and normalizes path case on case-insensitive platforms so
 * Keychain lookups and deletions (`forget`) always match the exact same database file.
 */
export function canonicalizeSecretPath(filePath: string): string {
  let resolved: string;
  try {
    resolved = fs.realpathSync.native(filePath);
  } catch {
    resolved = path.resolve(filePath);
  }
  return CASE_INSENSITIVE_FS ? resolved.toLowerCase() : resolved;
}

/**
 * Manages optional, opt-in encrypted database credentials using VS Code's
 * OS-keychain-backed `SecretStorage` API. Credentials are never written to logs
 * or plaintext workspace settings.
 */
export class SecretManager {
  constructor(private readonly secrets: vscode.SecretStorage) {}

  private keyFor(filePath: string): string {
    return `${SECRET_PREFIX}${canonicalizeSecretPath(filePath)}`;
  }

  private legacyKeyFor(filePath: string): string {
    return `${SECRET_PREFIX}${path.resolve(filePath)}`;
  }

  async get(filePath: string): Promise<DatabaseEncryptionConfig | null> {
    const canonicalKey = this.keyFor(filePath);
    let raw = await this.secrets.get(canonicalKey);
    if (!raw) {
      const legacyKey = this.legacyKeyFor(filePath);
      if (legacyKey !== canonicalKey) {
        raw = await this.secrets.get(legacyKey);
      }
    }
    if (!raw) {
      return null;
    }
    try {
      const parsed = JSON.parse(raw) as DatabaseEncryptionConfig;
      if (typeof parsed.passphrase !== 'string' || typeof parsed.cipher !== 'string') {
        return null;
      }
      return parsed;
    } catch {
      return null;
    }
  }

  async save(filePath: string, config: DatabaseEncryptionConfig): Promise<void> {
    await this.secrets.store(this.keyFor(filePath), JSON.stringify(config));
  }

  async forget(filePath: string): Promise<void> {
    const canonicalKey = this.keyFor(filePath);
    const legacyKey = this.legacyKeyFor(filePath);
    await this.secrets.delete(canonicalKey);
    if (legacyKey !== canonicalKey) {
      await this.secrets.delete(legacyKey);
    }
  }

  async has(filePath: string): Promise<boolean> {
    const canonicalKey = this.keyFor(filePath);
    if ((await this.secrets.get(canonicalKey)) !== undefined) {
      return true;
    }
    const legacyKey = this.legacyKeyFor(filePath);
    if (legacyKey !== canonicalKey) {
      return (await this.secrets.get(legacyKey)) !== undefined;
    }
    return false;
  }
}
