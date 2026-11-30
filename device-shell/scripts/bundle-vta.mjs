#!/usr/bin/env node
/**
 * bundle-vta — compile `@coactos/vta-core` (+ the Node SQLite DataSource) into a
 * single ESM file the embedded Node agent can import: `www/nodejs/vta.bundle.mjs`.
 *
 * The agent runs plain JS (nodejs-mobile, no TypeScript loader), and the app's
 * trust layer is TypeScript, so we bundle it here. Node built-ins stay external —
 * the agent provides `node:sqlite`, `node:crypto`, `node:fs`, `node:path`.
 *
 *   npm run bundle:vta        (then `npm run ios:sync` / `android:build`)
 */
import { build } from 'esbuild';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPO = path.resolve(ROOT, '..');

await build({
  entryPoints: [path.join(ROOT, 'scripts', 'agent-vta-entry.ts')],
  absWorkingDir: REPO,
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  external: ['node:*'],
  outfile: path.join(ROOT, 'www', 'nodejs', 'vta.bundle.mjs'),
  logLevel: 'info',
});

console.log('[bundle-vta] wrote www/nodejs/vta.bundle.mjs');
