// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * Extracts official Google Material Symbols (Apache 2.0) SVG path data from
 * `@material-symbols/svg-400` into:
 *   1. `media/icons/*.svg` (light/dark variants for VS Code TreeView & Activity Bar)
 *   2. `src/webview/components/icons/materialSymbolPaths.ts` (inline SVG path constants)
 *
 * Specifically guarantees official Material Symbols `key` filled (`key-fill.svg`)
 * for Primary Keys and outlined (`key.svg`) for Foreign Keys.
 */
import fs from 'node:fs';
import path from 'node:path';

const rootDir = process.cwd();
const svgSourceDir = path.join(rootDir, 'node_modules/@material-symbols/svg-400/outlined');
const mediaIconsDir = path.join(rootDir, 'media/icons');
const webviewIconsFile = path.join(rootDir, 'src/webview/components/icons/materialSymbolPaths.ts');

const ICON_MAP = {
  keyFilled: 'key-fill.svg',
  keyOutlined: 'key.svg',
  database: 'database.svg',
  lock: 'lock.svg',
  table: 'table_chart.svg',
  view: 'visibility.svg',
  column: 'view_column.svg',
  index: 'bolt.svg',
  trigger: 'electric_bolt.svg',
};

const SAFE_VIEWBOX_RE = /^-?\d+(?:\.\d+)?(?:\s+-?\d+(?:\.\d+)?){3}$/;
const SAFE_PATH_D_RE = /^[0-9A-Za-z.,\s+-]+$/;

function extractPathData(svgFileName) {
  const fullPath = path.join(svgSourceDir, svgFileName);
  const raw = fs.readFileSync(fullPath, 'utf8');
  const viewBoxMatch = raw.match(/viewBox="([^"]+)"/);
  const pathMatch = raw.match(/<path[^>]*d="([^"]+)"/);
  if (!pathMatch) {
    throw new Error(`Could not extract SVG path from ${fullPath}`);
  }
  const viewBox = viewBoxMatch ? viewBoxMatch[1].trim() : '0 -960 960 960';
  const d = pathMatch[1].trim();
  if (!SAFE_VIEWBOX_RE.test(viewBox)) {
    throw new Error(`Unsafe SVG viewBox attribute in ${fullPath}: "${viewBox}"`);
  }
  if (!SAFE_PATH_D_RE.test(d)) {
    throw new Error(`Unsafe SVG path data in ${fullPath}`);
  }
  return { viewBox, d };
}

function makeSvg(viewBox, d, fill) {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}" width="16" height="16" fill="${fill}"><path d="${d}"/></svg>\n`;
}

fs.mkdirSync(mediaIconsDir, { recursive: true });
fs.mkdirSync(path.dirname(webviewIconsFile), { recursive: true });

const extracted = {};

for (const [key, filename] of Object.entries(ICON_MAP)) {
  const { viewBox, d } = extractPathData(filename);
  extracted[key] = { viewBox, d };

  // VS Code TreeView icons need distinct light/dark files; primary/foreign keys use high-contrast accent/foreground fills.
  const lightColor = key === 'keyFilled' ? '#b8860b' : key === 'keyOutlined' ? '#005fb8' : '#424242';
  const darkColor = key === 'keyFilled' ? '#e5c07b' : key === 'keyOutlined' ? '#61afef' : '#c5c5c5';

  fs.writeFileSync(path.join(mediaIconsDir, `${key}-light.svg`), makeSvg(viewBox, d, lightColor));
  fs.writeFileSync(path.join(mediaIconsDir, `${key}-dark.svg`), makeSvg(viewBox, d, darkColor));
}

// Activity Bar icon must be monochrome SVG with currentColor
fs.writeFileSync(
  path.join(mediaIconsDir, 'database-activity.svg'),
  makeSvg(extracted.database.viewBox, extracted.database.d, 'currentColor')
);

const tsOutput = `// SPDX-License-Identifier: AGPL-3.0-or-later
// Auto-generated from @material-symbols/svg-400 (Apache-2.0) by scripts/extract-material-icons.mjs

export interface MaterialSymbolSvgData {
  readonly viewBox: string;
  readonly d: string;
}

export const MATERIAL_SYMBOLS: Record<string, MaterialSymbolSvgData> = ${JSON.stringify(extracted, null, 2)};
`;

fs.writeFileSync(webviewIconsFile, tsOutput);
console.log(`Extracted ${Object.keys(extracted).length} official Material Symbols icons.`);
