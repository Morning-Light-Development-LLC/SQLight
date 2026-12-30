# Security Policy

**Morning Light Development LLC** takes the security of **SQLight** and our users' databases seriously.

## Supported Versions

| Version | Supported |
| --- | --- |
| `0.1.x` | Yes |

## Reporting a Vulnerability

**Please do not report security vulnerabilities through public GitHub issues, pull requests, or discussions.**

Instead, please report them privately using GitHub Private Vulnerability Reporting:

- **Report privately**: [https://github.com/Morning-Light-Development-LLC/SQLight/security/advisories/new](https://github.com/Morning-Light-Development-LLC/SQLight/security/advisories/new)

### What to Include
- A clear description of the vulnerability and potential impact.
- Minimal reproduction steps or a sanitized proof-of-concept database (never include real production data, passphrases, or encryption keys).
- Affected SQLight version, VS Code version, and operating system.

### Response Expectations
- We aim to acknowledge receipt of private vulnerability reports within **3 business days**.
- We will coordinate with you on root-cause verification, remediation, and disclosure timing once a fix is ready.

## Security Design Principles in SQLight

SQLight is engineered with defense-in-depth safeguards across every layer:

- **OS Process Isolation**: Each open database runs native SQLite inside a dedicated forked OS child process (`child_process.fork`) with a minimal allowlisted environment—isolating native C/C++ execution from the VS Code Extension Host and host environment secrets.
- **Defensive SQLite Defaults**: Every connection enforces `PRAGMA trusted_schema = OFF;` and `PRAGMA cell_size_check = ON;`, skips probing virtual tables during schema inspection, and rejects `file:` URI filenames.
- **VS Code Workspace Trust**: In untrusted workspaces (Restricted Mode), SQLight opens databases in **Read-Only** mode, disables auto-commit and automatic Keychain unlock, blocks `.sql` file execution, and scopes security-sensitive settings to `application`.
- **Credential Protection**: Passphrases and raw hex keys are applied via the binary `db.key(Buffer)` API (never SQL string interpolation), zeroed immediately after application, never logged, and never retained in Extension Host memory. Closing a database editor tab immediately terminates its child process and clears the session. Opt-in passphrase persistence uses VS Code's OS-keychain-backed `SecretStorage` with canonicalized paths.
- **Encrypted Temporary & Deleted Storage**: Encrypted connections enforce `PRAGMA temp_store = MEMORY;` and `PRAGMA secure_delete = ON;`. Exporting from an encrypted database displays an explicit plaintext warning and writes files with owner-only (`0600`) permissions.
- **SQL Injection, Export & IPC Defenses**: All CRUD operations, filters, sorting, and foreign-key lookups use strictly parameterized bindings (`?`), schema-validated column names, escaped double-quoted identifiers, an explicit allowlist for cipher pragmas, optimistic concurrency checks on staged mutations, runtime IPC request validation, sanitized export filenames, and default-on CSV formula neutralization.
- **Strict Webview Isolation & DoS Caps**: Webviews enforce a nonce-based Content Security Policy (`default-src 'none'`) with all assets bundled offline (zero external network requests), inline cell inspection capped at 1 MB with streaming chunked file export, and SHA-256 verification of bundled native prebuilt binaries in CI.
