// SPDX-License-Identifier: AGPL-3.0-or-later

const FORMULA_TRIGGER_ALWAYS = /^[=@\t\r]/;
const NUMERIC_SIGNED_RE = /^[+-](?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
const MAX_FILENAME_LENGTH = 120;

/**
 * Sanitizes a database table name or user-supplied label for safe use as a default filename
 * in OS Save dialogs. Strips path separators, parent traversals (`..`), control characters,
 * and platform-reserved characters so an untrusted table name can never pre-populate an
 * arbitrary directory or hidden dotfile.
 */
export function sanitizeExportFilename(rawName: string, fallback = 'export'): string {
  if (typeof rawName !== 'string') {
    return fallback;
  }

  // Strip control characters, path-traversal segments, leading dots, and reserved filename chars.
  let cleaned = rawName
    .replace(/[\x00-\x1f\x7f]/g, '')
    .replace(/(?:\.\.[/\\])+/g, '')
    .replace(/^[.\s]+|[.\s]+$/g, '')
    .replace(/[\\/:"*?<>|]+/g, '_')
    .replace(/\.{2,}/g, '_')
    .replace(/\s+/g, ' ')
    .trim();

  // Re-enforce no leading/trailing dots or spaces after replacements.
  cleaned = cleaned.replace(/^[.\s]+|[.\s]+$/g, '');

  if (cleaned.length > MAX_FILENAME_LENGTH) {
    cleaned = cleaned.slice(0, MAX_FILENAME_LENGTH).replace(/[.\s]+$/g, '');
  }

  // Guard Windows reserved device names (CON, PRN, AUX, NUL, COM1-9, LPT1-9).
  if (!cleaned || /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(cleaned)) {
    return fallback;
  }

  return cleaned;
}

/**
 * Neutralizes spreadsheet formula injection (CSV injection) when `enabled` is true.
 * Prefixes text values starting with `=`, `@`, `\t`, `\r`, or non-numeric `+`/`-`
 * with a leading single quote (`'`) so Excel, Calc, and Sheets treat them as literal text.
 * Plain signed numeric values (e.g. `-42.5`, `+3.14`) are preserved as-is.
 */
export function neutralizeCsvFormula(value: string, enabled = true): string {
  if (!enabled || value.length === 0) {
    return value;
  }
  if (FORMULA_TRIGGER_ALWAYS.test(value)) {
    return `'${value}`;
  }
  if ((value[0] === '+' || value[0] === '-') && !NUMERIC_SIGNED_RE.test(value.trim())) {
    return `'${value}`;
  }
  return value;
}

/**
 * Formats a string cell value for RFC 4180 CSV output with optional formula neutralization.
 */
export function escapeCsvCell(value: string, neutralizeFormulas = true): string {
  const safe = neutralizeCsvFormula(value, neutralizeFormulas);
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}
