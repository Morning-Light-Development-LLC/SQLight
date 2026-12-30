<p align="center">
  <img src="media/icon.png" alt="SQLight logo" width="96" height="96" />
</p>

<h1 align="center">SQLight</h1>

<p align="center">
  <a href="https://github.com/Morning-Light-Development-LLC/SQLight/actions/workflows/ci.yml">
    <img src="https://github.com/Morning-Light-Development-LLC/SQLight/actions/workflows/ci.yml/badge.svg" alt="CI" />
  </a>
  <a href="https://github.com/Morning-Light-Development-LLC/SQLight/blob/master/LICENSE">
    <img src="https://img.shields.io/badge/License-AGPL_v3%2B-blue.svg" alt="License: AGPL v3+" />
  </a>
</p>

**SQLight** is a fast, accessible, VS Code theme-native extension developed by **Morning Light Development LLC** for browsing, editing, visualizing, and querying SQLite databases — including multi-gigabyte and encrypted databases — with **no database size limit**.

- **Repository**: [github.com/Morning-Light-Development-LLC/SQLight](https://github.com/Morning-Light-Development-LLC/SQLight)
- **Issues & Feature Requests**: [GitHub Issues](https://github.com/Morning-Light-Development-LLC/SQLight/issues)
- **Contributing**: [CONTRIBUTING.md](./CONTRIBUTING.md)
- **Security Policy**: [SECURITY.md](./SECURITY.md)
- **Privacy Policy**: [PRIVACY.md](./PRIVACY.md)

---

## Screenshots

### Data Browser, Per-Column Filters & Clickable Foreign Keys
Browse arbitrarily large tables with virtual scrolling, per-column header filters, Material Symbols filled Primary Key & outlined Foreign Key icons, and clickable foreign key navigation.

![SQLight Data tab showing tables, views, filled primary key and outlined foreign key Material Symbols icons, per-column header filters, and clickable foreign key links](docs/screenshots/sample-store-data-tab.png)

### Related Record Drawer (Foreign Key Navigation)
Click any foreign key cell (or press `F12`) to inspect the referenced record in a slide-over drawer with chained breadcrumb navigation across nested foreign keys and one-click **Open in Table View**.

![SQLight Data tab on a 100,000-row order_items table with the Related Record drawer open for products(1025), showing nested clickable category_id foreign key and Open in products Table View button](docs/screenshots/sample-store-data-tab-related-record.png)

### Visual Relationships (ER Diagram)
Explore table relationships with an interactive, auto-laid-out Entity-Relationship diagram featuring directional crow's-foot connectors, pan/zoom, and a keyboard-accessible list view.

![SQLight Relationships tab showing an interactive 8-table ER diagram with directional foreign key connectors and PK/FK key icons](docs/screenshots/sample-store-relationships-tab.png)

### Table Schema, Indexes & Definition SQL
Inspect fields, data types, nullability, defaults, foreign key targets, indexes, and the table's `CREATE TABLE` DDL.

![SQLight Schema tab showing columns, data types, key icons, foreign key references, indexes, and CREATE TABLE SQL](docs/screenshots/sample-store-schema-tab.png)

### Embedded SQLite Query Console
Write and execute SQLite queries with VS Code-themed syntax highlighting, live schema-aware autocomplete, query history, `EXPLAIN QUERY PLAN`, and CSV/JSON export.

![SQLight SQL Query tab running a multi-table join across 40,000 orders in 34ms with syntax highlighting and tabular results](docs/screenshots/sample-store-sql-query-tab.png)

### Encrypted Databases (SQLCipher & Multiple Ciphers)
Automatically detects encrypted SQLite files and unlocks them on demand with multi-cipher support, raw hex keys, advanced cipher pragmas, and optional OS Keychain persistence.

![SQLight Unlock Encrypted Database dialog with cipher selector, passphrase input, raw hex key option, and OS Keychain toggle](docs/screenshots/sample-encrypted-unlock-dialog.png)

![SQLight Data tab viewing an unlocked SQLCipher v4 encrypted database with the Encrypted badge](docs/screenshots/sample-encrypted-data-tab.png)

---

## Features

- **No Database Size Limit & Process Isolation**: Uses native disk-backed page I/O (`better-sqlite3-multiple-ciphers` via Node-API in a dedicated OS-isolated child process with minimal environment) with bounded page cache (`PRAGMA cache_size`), server-side pagination, SQL-level large `TEXT`/`BLOB` preview truncation, 1 MB-capped inline cell inspection with chunked **Save Cell to File…**, and streaming `Save As` backup. Never buffers entire `.sqlite` files into RAM.
- **Encrypted Databases & Workspace Trust**: Automatic encryption detection with support for **SQLCipher v1–v4**, **ChaCha20-Poly1305**, **AES-128/256 CBC (wxSQLite3)**, **Ascon-128**, **RC4**, raw hex keys, and custom cipher pragmas. Applies keys via binary `Buffer` (zeroed immediately), enforces `PRAGMA trusted_schema = OFF`, `PRAGMA cell_size_check = ON`, `PRAGMA temp_store = MEMORY`, and `PRAGMA secure_delete = ON`, supports VS Code Workspace Trust (Read-Only in Restricted Mode), and offers optional opt-in OS Keychain storage via VS Code `SecretStorage`.
- **Tables, Fields & Data Types**: Browse tables, views, columns, data types, nullability, defaults, indexes, and triggers in both the **Custom Editor** and the **SQLight Sidebar Explorer**.
- **Material Symbols Key Icons**: Uses official Google Material Symbols `key` **filled** for Primary Keys and **outlined** for Foreign Keys (bundled offline under Apache 2.0).
- **CRUD Operations**: Inline cell editing, Insert Row dialog, multi-row delete, support for both `rowid` and `WITHOUT ROWID` composite-key tables, staged edits with **SQL Preview** and atomic `BEGIN IMMEDIATE ... COMMIT` transactions (wired to VS Code `Cmd/Ctrl+S` & Revert), plus an optional **Auto-Commit** toggle.
- **Visual Relationships (ER Diagram)**: Auto-laid-out interactive Entity-Relationship diagram with directional crow's-foot FK connectors, pan/zoom, drag-to-rearrange, highlight-on-hover, click-to-open, and a keyboard/screen-reader **Accessible List View**.
- **Clickable Foreign Keys**: Click any Foreign Key cell (or press `F12`) to inspect the related record(s) in a slide-over drawer with chained multi-hop breadcrumbs (`order_items → orders → customers`) and one-click **"Open in Table View"**.
- **SQLite Query Runner & Syntax Highlighting**:
  - **Embedded SQL Console**: CodeMirror 6 editor with SQLite syntax highlighting, live schema-aware table/column autocomplete, `EXPLAIN QUERY PLAN`, query history, query cancellation, and CSV/JSON export.
  - **Native `.sql` File Integration**: SQLite TextMate grammar, Status Bar database picker, and inline CodeLens (`▶ Run SQL`) for running `.sql` files or selections directly from VS Code text editors.
- **VS Code Theme Native & WCAG 2.1 AA Accessible**: Styled exclusively with `--vscode-*` CSS theme tokens (Light, Dark, High Contrast Dark, High Contrast Light), semantic ARIA grid roles, full keyboard navigation, live announcements, and reduced-motion support.

---

## Tech Stack

| Layer | Technology |
| --- | --- |
| Extension Host | TypeScript, VS Code Extension API (`CustomEditorProvider`, `TreeDataProvider`, `CodeLensProvider`, `SecretStorage`) |
| Database Engine | `better-sqlite3-multiple-ciphers` (Node-API / N-API) in isolated `child_process.fork` workers |
| Webview UI | React 19, TypeScript, Vite, `@tanstack/react-virtual` |
| SQL Editor & Highlighting | CodeMirror 6 (`@codemirror/lang-sql` SQLite dialect) + TextMate SQLite grammar |
| Relationship Diagram | `@dagrejs/dagre` + accessible interactive SVG/HTML cards |
| Icons | Official Google Material Symbols (`@material-symbols/svg-400`, Apache 2.0) |
| Testing | Vitest, Testing Library (`jsdom`) |

---

## Folder Structure

```text
sqlight/
├── LICENSE                       # GNU AGPL v3.0
├── THIRD_PARTY_NOTICES.md        # Third-party OSS attributions
├── README.md                     # Project documentation
├── CHANGELOG.md                  # Release history
├── CONTRIBUTING.md               # Contribution guidelines
├── SECURITY.md                   # Security policy & vulnerability reporting
├── PRIVACY.md                    # Privacy policy (100% local, zero telemetry)
├── package.json                  # VS Code extension manifest & scripts
├── esbuild.config.mjs            # Extension host & worker bundler
├── vite.config.mts               # Webview UI bundler
├── vitest.config.mts             # Vitest test runner configuration
├── .github/                      # Issue/PR templates & GitHub Actions CI
├── docs/screenshots/             # README & Marketplace screenshots
├── scripts/
│   └── extract-material-icons.mjs
├── media/icons/                  # Bundled Material Symbols SVGs (light/dark)
├── syntaxes/                     # SQLite TextMate grammar & language config
├── src/
│   ├── shared/                   # Domain types, IPC protocol, safe SQL identifiers
│   ├── database/                 # Isolated child-process DB engine, cipher config, schema inspector, SQL builder
│   ├── extension/                # Custom Editor, Sidebar Explorer, SecretStorage, native .sql runner
│   └── webview/                  # React UI (DataGrid, FkPeekDrawer, ErDiagram, SqlConsole, etc.)
└── test/                         # Unit, integration (plaintext + encrypted + large DB), and a11y tests
```

---

## Setup, Build & Run Instructions

### Prerequisites
- Node.js 20+ (22 LTS or 24 recommended)
- Visual Studio Code 1.90+

### Install & Build

```bash
npm install
npm run extract:icons
npm run typecheck
npm run build
```

### Run Tests

```bash
npm test
```

### Run in VS Code (Extension Development Host)
1. Open the repository folder in Visual Studio Code (`code .`).
2. Press `F5` (uses `.vscode/launch.json` → **Run SQLight Extension**).
3. Open any `.sqlite`, `.sqlite3`, or `.db` file in the Extension Development Host window.

### Package `.vsix`

```bash
npx @vscode/vsce package
```

---

## Environment Variables & Settings

SQLight requires **no environment variables** at runtime. All preferences are configured via VS Code Settings:

| Setting | Default | Description |
| --- | --- | --- |
| `sqlight.defaultPageSize` | `100` | Default number of rows fetched per page in the Data Grid (`10`–`5000`). |
| `sqlight.maxQueryRows` | `1000` | Maximum rows returned per page for ad-hoc SQL queries (`50`–`50000`). |
| `sqlight.enableForeignKeysByDefault` | `true` | Runs `PRAGMA foreign_keys = ON` when opening databases. |
| `sqlight.autoCommitByDefault` | `false` | Commit CRUD edits immediately instead of staging for review. |
| `sqlight.cacheSizeMB` | `64` | Bounded SQLite page cache size in MB per open database (`8`–`1024`). |
| `sqlight.csvNeutralizeFormulas` | `true` | Neutralize spreadsheet formula triggers (`=`, `@`, tab, CR, non-numeric `+`/`-`) in CSV exports. |

---

## Known Limitations

- **Native Prebuild Platform Coverage**: `better-sqlite3-multiple-ciphers` ships N-API prebuilt binaries for mainstream macOS, Windows, and Linux (`x64`/`arm64`, Linux glibc ≥ 2.35). Other targets require a local C++ build toolchain during `npm install`. When publishing to the VS Code Marketplace, build target-specific `.vsix` packages (`vsce package --target <platform>`).
- **Views**: SQLite views are read-only in the Data Grid unless modified through `INSTEAD OF` triggers in the SQL Console.
- **Encrypted Databases**: Passphrase persistence in the OS Keychain is opt-in and can be cleared at any time via **Forget Key** or `SQLight: Forget Saved Passphrase`.

---

## License

Copyright © 2026 **Morning Light Development LLC**.

SQLight is free software: you can redistribute it and/or modify it under the terms of the **GNU Affero General Public License as published by the Free Software Foundation, either version 3 of the License, or (at your option) any later version**.

See [LICENSE](./LICENSE) for the full license text and [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md) for third-party attributions.
