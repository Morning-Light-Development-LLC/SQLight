// SPDX-License-Identifier: AGPL-3.0-or-later
import * as esbuild from 'esbuild';

const watch = process.argv.includes('--watch');

/** @type {import('esbuild').BuildOptions} */
const commonOptions = {
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'cjs',
  sourcemap: true,
  external: ['vscode', 'better-sqlite3-multiple-ciphers'],
  logLevel: 'info',
};

async function build() {
  const configs = [
    {
      ...commonOptions,
      entryPoints: ['src/extension/extension.ts'],
      outfile: 'dist/extension.js',
    },
    {
      ...commonOptions,
      entryPoints: ['src/database/dbWorker.ts'],
      outfile: 'dist/dbWorker.js',
    },
  ];

  if (watch) {
    const contexts = await Promise.all(configs.map((cfg) => esbuild.context(cfg)));
    await Promise.all(contexts.map((ctx) => ctx.watch()));
    console.log('Watching extension and worker bundles...');
  } else {
    await Promise.all(configs.map((cfg) => esbuild.build(cfg)));
  }
}

build().catch((err) => {
  console.error(err);
  process.exit(1);
});
