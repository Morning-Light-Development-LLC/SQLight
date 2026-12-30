# Contributing to SQLight

Thank you for your interest in contributing to **SQLight**, maintained by **Morning Light Development LLC**!

- **Repository**: [https://github.com/Morning-Light-Development-LLC/SQLight](https://github.com/Morning-Light-Development-LLC/SQLight)
- **Issues**: [https://github.com/Morning-Light-Development-LLC/SQLight/issues](https://github.com/Morning-Light-Development-LLC/SQLight/issues)

---

## Development Setup

### Prerequisites
- Node.js 20+ (22 LTS or 24 recommended)
- Visual Studio Code 1.90+

### Getting Started

```bash
npm install
npm run extract:icons
npm run typecheck
npm run build
npm test
```

To launch SQLight in a VS Code Extension Development Host window, open the repository in VS Code (`code .`) and press `F5`.

---

## Engineering & Design Standards

All contributions should follow these core project standards:

1. **Zero Database Size Limit & Responsiveness**
   - Never buffer entire `.sqlite` files into memory in the Extension Host or Webview.
   - Keep disk I/O, decryption, and SQL execution inside the isolated Node.js child process (`src/database/dbWorker.ts`).
   - Use pagination, SQL-level large `TEXT`/`BLOB` truncation, and virtualized lists for table data and query results.
2. **VS Code Theme Fidelity**
   - Never introduce hardcoded hex/RGB colors in Webview CSS. Use VS Code `--vscode-*` CSS theme tokens exclusively.
   - Verify changes across Light, Dark, High Contrast Dark, and High Contrast Light themes.
3. **Accessibility (WCAG 2.1 AA)**
   - Ensure full keyboard navigation (`Tab`, Arrow keys, `Enter`/`F2`, `F12`, `Escape`), semantic ARIA roles/labels, visible focus rings, `aria-live` status feedback, and `prefers-reduced-motion` support.
4. **Material Symbols Icons**
   - Use official Google Material Symbols `key` **filled** for Primary Keys and **outlined** for Foreign Keys, bundled offline via `scripts/extract-material-icons.mjs`.
5. **Security**
   - Always use parameterized SQL bindings (`?`) and `quoteIdent()` for identifiers.
   - Never log or persist encryption passphrases outside VS Code's opt-in `SecretStorage`.
   - Maintain the strict offline Content Security Policy in Webviews (no external network/CDN requests).
6. **Code Quality & Tests**
   - Keep functions focused, readable, and well-typed under TypeScript `strict: true`.
   - Add or update unit, integration, or accessibility tests under `test/` for all behavioral changes.
   - Include the `// SPDX-License-Identifier: AGPL-3.0-or-later` header in new source files.

---

## Submitting Issues & Pull Requests

### Reporting Bugs or Requesting Features
- Use the structured **Bug Report** or **Feature Request** forms in [GitHub Issues](https://github.com/Morning-Light-Development-LLC/SQLight/issues/new/choose).
- **Never** attach confidential databases, real passphrases, or raw encryption keys to public issues.
- For security vulnerabilities, follow [SECURITY.md](./SECURITY.md) instead of opening a public issue.

### Pull Request Checklist
Before opening a Pull Request, ensure:
- `npm run typecheck` passes with zero errors.
- `npm run build` succeeds cleanly for the extension host, worker, and webview.
- `npm test` passes completely.
- Documentation (`README.md`, comments) is updated if settings, commands, or architecture changed.

---

## Licensing

SQLight is licensed under the **GNU Affero General Public License v3.0 or later (`AGPL-3.0-or-later`)**. By submitting a contribution to this repository, you agree that your contribution will be licensed under the same `AGPL-3.0-or-later` license.
