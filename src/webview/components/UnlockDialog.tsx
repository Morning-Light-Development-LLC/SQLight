// SPDX-License-Identifier: AGPL-3.0-or-later
import React, { useState } from 'react';
import { MaterialSymbolIcon } from './icons/MaterialKeyIcon';
import type { CipherProfile, DatabaseEncryptionConfig } from '../../shared/types';

interface UnlockDialogProps {
  readonly fileName: string;
  readonly error: string | null;
  readonly busy: boolean;
  readonly onUnlock: (config: DatabaseEncryptionConfig, rememberInKeychain: boolean) => void;
}

const CIPHER_OPTIONS: ReadonlyArray<{ value: CipherProfile; label: string }> = [
  { value: 'sqlcipher4', label: 'SQLCipher v4 (Default)' },
  { value: 'sqlcipher3', label: 'SQLCipher v3' },
  { value: 'sqlcipher2', label: 'SQLCipher v2' },
  { value: 'sqlcipher1', label: 'SQLCipher v1' },
  { value: 'chacha20', label: 'ChaCha20-Poly1305 (SQLite3MultipleCiphers)' },
  { value: 'aes256cbc', label: 'AES-256 CBC (wxSQLite3)' },
  { value: 'aes128cbc', label: 'AES-128 CBC (wxSQLite3)' },
  { value: 'ascon128', label: 'Ascon-128' },
  { value: 'rc4', label: 'RC4 (Legacy System.Data.SQLite)' },
  { value: 'custom', label: 'Custom Cipher Pragmas' },
];

const WEAK_LEGACY_CIPHERS = new Set<CipherProfile>(['rc4', 'sqlcipher1', 'sqlcipher2']);

/**
 * Accessible unlock prompt for encrypted SQLite databases (SQLCipher & Multiple Ciphers).
 */
export const UnlockDialog: React.FC<UnlockDialogProps> = ({
  fileName,
  error,
  busy,
  onUnlock,
}) => {
  const [passphrase, setPassphrase] = useState('');
  const [showPassphrase, setShowPassphrase] = useState(false);
  const [isRawHexKey, setIsRawHexKey] = useState(false);
  const [cipher, setCipher] = useState<CipherProfile>('sqlcipher4');
  const [rememberInKeychain, setRememberInKeychain] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [pageSize, setPageSize] = useState('');
  const [kdfIter, setKdfIter] = useState('');
  const [hmacAlgorithm, setHmacAlgorithm] = useState('');

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const customPragmas: Record<string, string | number> = {};
    if (pageSize.trim()) {
      customPragmas.cipher_page_size = Number.parseInt(pageSize.trim(), 10);
    }
    if (kdfIter.trim()) {
      customPragmas.kdf_iter = Number.parseInt(kdfIter.trim(), 10);
    }
    if (hmacAlgorithm.trim()) {
      customPragmas.hmac_algorithm = hmacAlgorithm.trim();
    }

    onUnlock(
      {
        passphrase,
        isRawHexKey,
        cipher,
        customPragmas: Object.keys(customPragmas).length > 0 ? customPragmas : undefined,
      },
      rememberInKeychain
    );
  };

  return (
    <main className="sq-unlock-wrap" aria-labelledby="unlock-heading">
      <form className="sq-unlock-card" onSubmit={handleSubmit}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <MaterialSymbolIcon name="lock" size={20} />
          <h1 id="unlock-heading" style={{ margin: 0, fontSize: 15 }}>
            Unlock Encrypted Database
          </h1>
        </div>

        <p style={{ margin: 0, fontSize: 12, color: 'var(--sq-muted)' }}>
          <strong>{fileName}</strong> is encrypted. Select the cipher profile and enter the
          passphrase or raw hex key to decrypt pages on demand.
        </p>

        {error ? (
          <div className="sq-alert error" role="alert" style={{ margin: 0 }}>
            {error}
          </div>
        ) : null}

        <div className="sq-field">
          <label htmlFor="sq-cipher-select">Encryption Cipher</label>
          <select
            id="sq-cipher-select"
            className="sq-select"
            value={cipher}
            onChange={(e) => setCipher(e.target.value as CipherProfile)}
            disabled={busy}
          >
            {CIPHER_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>

        {WEAK_LEGACY_CIPHERS.has(cipher) ? (
          <div className="sq-alert error" role="note" style={{ margin: 0, fontSize: 12 }}>
            <strong>Legacy cipher warning:</strong> {cipher.toUpperCase()} has known cryptographic
            weaknesses. Use it only to open existing legacy databases—prefer SQLCipher v4 or
            ChaCha20-Poly1305 for new databases.
          </div>
        ) : null}

        <div className="sq-field">
          <label htmlFor="sq-passphrase-input">
            {isRawHexKey ? 'Raw Hex Key' : 'Passphrase'}
          </label>
          <div style={{ display: 'flex', gap: 6 }}>
            <input
              id="sq-passphrase-input"
              className="sq-input"
              style={{ flex: 1 }}
              type={showPassphrase ? 'text' : 'password'}
              value={passphrase}
              onChange={(e) => setPassphrase(e.target.value)}
              placeholder={isRawHexKey ? 'e.g. 2DD29CA851E7B56E...' : 'Enter database passphrase'}
              autoFocus
              required
              disabled={busy}
              autoComplete="off"
            />
            <button
              type="button"
              className="sq-btn ghost"
              onClick={() => setShowPassphrase((v) => !v)}
              aria-pressed={showPassphrase}
            >
              {showPassphrase ? 'Hide' : 'Show'}
            </button>
          </div>
        </div>

        <label className="sq-checkbox-label">
          <input
            type="checkbox"
            checked={isRawHexKey}
            onChange={(e) => setIsRawHexKey(e.target.checked)}
            disabled={busy}
          />
          <span>Key is raw hexadecimal (PRAGMA key = &quot;x&apos;...&apos;&quot;)</span>
        </label>

        <label className="sq-checkbox-label">
          <input
            type="checkbox"
            checked={rememberInKeychain}
            onChange={(e) => setRememberInKeychain(e.target.checked)}
            disabled={busy}
          />
          <span>Remember passphrase in OS Keychain (VS Code SecretStorage)</span>
        </label>

        <div>
          <button
            type="button"
            className="sq-btn ghost"
            onClick={() => setShowAdvanced((v) => !v)}
            aria-expanded={showAdvanced}
          >
            {showAdvanced ? 'Hide Advanced Cipher Pragmas' : 'Advanced Cipher Pragmas'}
          </button>
        </div>

        {showAdvanced ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8, paddingTop: 4 }}>
            <div className="sq-field">
              <label htmlFor="sq-page-size">Cipher Page Size (optional)</label>
              <input
                id="sq-page-size"
                className="sq-input"
                type="number"
                value={pageSize}
                onChange={(e) => setPageSize(e.target.value)}
                placeholder="e.g. 4096"
                disabled={busy}
              />
            </div>
            <div className="sq-field">
              <label htmlFor="sq-kdf-iter">KDF Iterations (optional)</label>
              <input
                id="sq-kdf-iter"
                className="sq-input"
                type="number"
                value={kdfIter}
                onChange={(e) => setKdfIter(e.target.value)}
                placeholder="e.g. 256000"
                disabled={busy}
              />
            </div>
            <div className="sq-field">
              <label htmlFor="sq-hmac-alg">HMAC Algorithm (optional)</label>
              <input
                id="sq-hmac-alg"
                className="sq-input"
                type="text"
                value={hmacAlgorithm}
                onChange={(e) => setHmacAlgorithm(e.target.value)}
                placeholder="e.g. HMAC_SHA512"
                disabled={busy}
              />
            </div>
          </div>
        ) : null}

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 4 }}>
          <button type="submit" className="sq-btn primary" disabled={busy || !passphrase}>
            {busy ? 'Unlocking…' : 'Unlock Database'}
          </button>
        </div>
      </form>
    </main>
  );
};
