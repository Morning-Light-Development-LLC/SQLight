// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * Verifies SHA-256 checksums of all bundled native prebuilt `.node` binaries shipped in
 * `better-sqlite3-multiple-ciphers@13.2.0` so CI fails immediately if any native binary
 * is unexpectedly modified or missing.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const EXPECTED_PACKAGE_VERSION = '13.2.0';

const EXPECTED_PREBUILD_SHA256 = Object.freeze({
  'darwin-arm64.node': '124d9ae45b387dd6176e093c4c1c0a16716bd215ac3ed55eff897cc4eba40b1d',
  'darwin-x64.node': '3442b672e1c6440da22bd17f8b0c7e8f18cfb1aac23fb9558135a87423c797e2',
  'linux-arm64.node': 'dd50d2c6f4f29b9ad2db6b66a4f51016883d56904c1ad1a3e5e19050cd1ef2d4',
  'linux-x64.node': '100cf11dd48c971aaafdb15563cb1251d3ac4c95f7a511deacb209f953f7fe48',
  'linuxmusl-arm64.node': 'bf48d2ba7a8a4b4f9ea8a700a7c84a84eaaffa72d7f1829dc7b655e0ed35948e',
  'linuxmusl-x64.node': '63c564f7294a0db8d9023ebf28353da4be4d6b925e2bda66e9c9fbbe58473a25',
  'win32-arm64.node': 'cc4812b4fc74626a08c3150b5351068ecff5adb1c093ac58c441ce677a2d688d',
  'win32-x64.node': '8850ca369b9cb58b4281ac6705a8905d29a7b78bef1660552a017ad9ee3c63d4',
});

const pkgDir = path.join(process.cwd(), 'node_modules', 'better-sqlite3-multiple-ciphers');
const pkgJsonPath = path.join(pkgDir, 'package.json');
const prebuildsDir = path.join(pkgDir, 'prebuilds');

if (!fs.existsSync(pkgJsonPath)) {
  console.error('ERROR: better-sqlite3-multiple-ciphers is not installed.');
  process.exit(1);
}

const pkg = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8'));
if (pkg.version !== EXPECTED_PACKAGE_VERSION) {
  console.error(
    `ERROR: better-sqlite3-multiple-ciphers version mismatch (found ${pkg.version}, expected ${EXPECTED_PACKAGE_VERSION}). Update scripts/verify-native-prebuilds.mjs after auditing the new release.`
  );
  process.exit(1);
}

if (!fs.existsSync(prebuildsDir)) {
  console.error(`ERROR: Expected prebuilds directory not found at ${prebuildsDir}`);
  process.exit(1);
}

const actualFiles = fs
  .readdirSync(prebuildsDir)
  .filter((f) => f.endsWith('.node'))
  .sort();
const expectedFiles = Object.keys(EXPECTED_PREBUILD_SHA256).sort();

if (actualFiles.length !== expectedFiles.length || actualFiles.some((f, i) => f !== expectedFiles[i])) {
  console.error(
    `ERROR: Prebuild file list mismatch.\nExpected: ${expectedFiles.join(', ')}\nActual:   ${actualFiles.join(', ')}`
  );
  process.exit(1);
}

for (const file of expectedFiles) {
  const fullPath = path.join(prebuildsDir, file);
  const actualHash = crypto.createHash('sha256').update(fs.readFileSync(fullPath)).digest('hex');
  const expectedHash = EXPECTED_PREBUILD_SHA256[file];
  if (actualHash !== expectedHash) {
    console.error(
      `ERROR: SHA-256 mismatch for ${file}\nExpected: ${expectedHash}\nActual:   ${actualHash}`
    );
    process.exit(1);
  }
}

console.log(
  `Verified ${expectedFiles.length} native prebuild binaries for better-sqlite3-multiple-ciphers@${EXPECTED_PACKAGE_VERSION}.`
);
