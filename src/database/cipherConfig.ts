// SPDX-License-Identifier: AGPL-3.0-or-later
import fs from 'node:fs';
import type Database from 'better-sqlite3-multiple-ciphers';
import type { CipherProfile, DatabaseEncryptionConfig } from '../shared/types';

const SQLITE_PLAINTEXT_HEADER = Buffer.from('SQLite format 3\0', 'ascii');

/**
 * Allowlisted custom cipher pragmas accepted from advanced encryption configuration.
 * Prevents arbitrary SQL injection through custom pragma keys.
 */
const ALLOWED_CUSTOM_PRAGMAS = new Set([
  'cipher',
  'legacy',
  'legacy_page_size',
  'kdf_iter',
  'fast_kdf_iter',
  'hmac_use',
  'hmac_pgno',
  'hmac_salt_mask',
  'kdf_algorithm',
  'hmac_algorithm',
  'plaintext_header_size',
  'cipher_page_size',
  'cipher_hmac_algorithm',
  'cipher_kdf_algorithm',
  'cipher_plaintext_header_size',
]);

/**
 * Inspects the first 16 bytes of a SQLite file on disk (without loading the file into RAM)
 * to determine whether the file is encrypted.
 * Returns false for missing or empty (0-byte) files.
 */
export function isLikelyEncryptedFile(filePath: string): boolean {
  let fd: number | null = null;
  try {
    const stat = fs.statSync(filePath);
    if (stat.size === 0) {
      return false;
    }
    const header = Buffer.alloc(16);
    fd = fs.openSync(filePath, 'r');
    const bytesRead = fs.readSync(fd, header, 0, 16, 0);
    if (bytesRead < 16) {
      return true;
    }
    return !header.equals(SQLITE_PLAINTEXT_HEADER);
  } catch {
    return false;
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // Ignore close error
      }
    }
  }
}

function escapeSqlString(value: string): string {
  return value.replace(/'/g, "''");
}

function resolveCipherPragmas(profile: CipherProfile): string[] {
  switch (profile) {
    case 'sqlcipher4':
      return ["PRAGMA cipher = 'sqlcipher'", 'PRAGMA legacy = 4'];
    case 'sqlcipher3':
      return ["PRAGMA cipher = 'sqlcipher'", 'PRAGMA legacy = 3'];
    case 'sqlcipher2':
      return ["PRAGMA cipher = 'sqlcipher'", 'PRAGMA legacy = 2'];
    case 'sqlcipher1':
      return ["PRAGMA cipher = 'sqlcipher'", 'PRAGMA legacy = 1'];
    case 'chacha20':
      return ["PRAGMA cipher = 'chacha20'"];
    case 'aes128cbc':
      return ["PRAGMA cipher = 'aes128cbc'"];
    case 'aes256cbc':
      return ["PRAGMA cipher = 'aes256cbc'"];
    case 'ascon128':
      return ["PRAGMA cipher = 'ascon128'"];
    case 'rc4':
      return ["PRAGMA cipher = 'rc4'"];
    case 'custom':
      return [];
  }
}

export class CipherConfigValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CipherConfigValidationError';
  }
}

/**
 * Applies cipher selection, custom pragmas, binary key material (via `db.key(Buffer)`),
 * memory-only temp store, and secure_delete to an open `better-sqlite3-multiple-ciphers`
 * database handle.
 *
 * Security:
 * - Uses `db.key(Buffer)` instead of SQL string interpolation (`PRAGMA key = '...'`)
 *   to eliminate SQL syntax/NUL-truncation risks and zeroes the key buffer immediately.
 * - Never logs or echoes passphrase/key material in thrown error messages.
 */
export function applyEncryptionConfig(
  db: Database.Database,
  config: DatabaseEncryptionConfig,
  readonly = false
): void {
  if (typeof config.passphrase !== 'string' || config.passphrase.includes('\0')) {
    throw new CipherConfigValidationError('Passphrase must be a valid string without NUL bytes.');
  }

  let keyBuf: Buffer;
  if (config.isRawHexKey) {
    const hex = config.passphrase.trim().replace(/^0x/i, '').replace(/^x'|'$/gi, '');
    if (!/^[0-9a-fA-F]+$/.test(hex) || hex.length % 2 !== 0) {
      throw new CipherConfigValidationError(
        'Raw hex key must contain an even number of hexadecimal characters.'
      );
    }
    keyBuf = Buffer.from(`x'${hex}'`, 'ascii');
  } else {
    keyBuf = Buffer.from(config.passphrase, 'utf8');
  }

  try {
    const cipherPragmas = resolveCipherPragmas(config.cipher);
    for (const pragma of cipherPragmas) {
      db.pragma(pragma.replace(/^PRAGMA\s+/i, ''));
    }

    if (config.customPragmas) {
      for (const [rawKey, rawVal] of Object.entries(config.customPragmas)) {
        const normalizedKey = rawKey.trim().toLowerCase();
        if (!ALLOWED_CUSTOM_PRAGMAS.has(normalizedKey)) {
          throw new CipherConfigValidationError(`Unsupported cipher pragma: "${rawKey}"`);
        }
        if (typeof rawVal === 'number') {
          if (!Number.isFinite(rawVal)) {
            throw new CipherConfigValidationError(`Invalid numeric value for pragma "${rawKey}"`);
          }
          db.pragma(`${normalizedKey} = ${Math.trunc(rawVal)}`);
        } else {
          const cleanVal = String(rawVal).trim();
          if (!/^[A-Za-z0-9_.-]+$/.test(cleanVal)) {
            throw new CipherConfigValidationError(`Invalid value for pragma "${rawKey}"`);
          }
          db.pragma(`${normalizedKey} = '${escapeSqlString(cleanVal)}'`);
        }
      }
    }

    db.key(keyBuf);

    // Prevent unencrypted temp sort files from touching disk when using encrypted DBs.
    db.pragma('temp_store = MEMORY');

    // Overwrite deleted content with zeroes on writable encrypted connections.
    if (!readonly) {
      db.pragma('secure_delete = ON');
    }
  } catch (err) {
    if (err instanceof CipherConfigValidationError) {
      throw err;
    }
    // Sanitize unexpected native errors so key/pragma fragments can never leak into UI/logs.
    throw new Error('Could not apply encryption configuration. Verify cipher settings and passphrase.');
  } finally {
    keyBuf.fill(0);
  }
}
