# Privacy Policy

**Effective Date:** December 28, 2026  
**Publisher:** Morning Light Development LLC  
**Product:** SQLight (Visual Studio Code Extension)  
**Repository:** [https://github.com/Morning-Light-Development-LLC/SQLight](https://github.com/Morning-Light-Development-LLC/SQLight)

---

## Summary

**SQLight does not collect, store, share, or transmit any personal data, database contents, queries, passphrases, or usage telemetry.** Everything runs 100% locally on your machine.

---

## Data Collection & Network Access

- **Zero Telemetry & Analytics**: SQLight includes no analytics SDKs, crash reporters, tracking pixels, or telemetry collection.
- **Zero External Network Requests**: SQLight does not connect to any remote servers operated by Morning Light Development LLC or any third party. All UI code, SQL syntax highlighters, and Material Symbols icons are bundled offline inside the extension, and Webviews enforce a strict Content Security Policy (`default-src 'none'`).
- **Database Files & Queries**: Your SQLite database files, table records, schemas, exports, and SQL queries are processed exclusively on your local device inside an isolated local Node.js child process.

## Encrypted Database Credentials

- Encryption passphrases and raw hex keys are **never logged**, **never sent over any network**, **never retained in Extension Host memory**, and **never written to plaintext settings or files** by SQLight.
- Closing a database editor tab immediately terminates its isolated database process and clears the active session.
- Encrypted database connections enforce `PRAGMA temp_store = MEMORY;` and `PRAGMA secure_delete = ON;` so unencrypted temporary sort data is not written to disk and deleted records are overwritten.
- If you explicitly opt in to **"Remember passphrase in OS Keychain"**, SQLight stores the credential locally using Visual Studio Code's encrypted `SecretStorage` API (backed by macOS Keychain, Windows Credential Manager, or Linux `libsecret`). You can delete any saved passphrase at any time using **Forget Key** in the editor toolbar or the `SQLight: Forget Saved Passphrase` command.
- Exporting data from an encrypted database warns you that exported CSV, JSON, or cell files are written as unencrypted plaintext and creates them with owner-only (`0600`) file permissions.

## Third-Party Platforms

- Visual Studio Code, the Visual Studio Code Marketplace, and GitHub (if you choose to open an issue or security advisory) operate under their own privacy policies independent of SQLight.

## Changes & Contact

If SQLight's privacy practices ever change, this document will be updated in the repository with a new effective date before any corresponding release.

For privacy questions or security concerns, please contact **Morning Light Development LLC** via [GitHub Issues](https://github.com/Morning-Light-Development-LLC/SQLight/issues) or [Private Vulnerability Reporting](https://github.com/Morning-Light-Development-LLC/SQLight/security/advisories/new).
