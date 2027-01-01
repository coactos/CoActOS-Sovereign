#!/usr/bin/env node
/**
 * build-web (S3, c) — export the CoActOS Expo web app into this shell's `www/`.
 *
 * The Expo app must include `mobile/src/device-bridge.ts` so the UI can drive the
 * embedded Node agent when it runs inside the shell (it falls back to the instance
 * REST client in a plain browser). `capacitor.config.json`'s `webDir` is `www`, so
 * whatever this writes is what the WebView loads.
 *
 *   npm run build:web                (always)
 *   node scripts/build-web.mjs --if-changed   (what a sync runs: only when the code has changed)
 *
 * The committed `www/` is a minimal fallback dev UI; this overwrites it with the
 * real app (git checkout device-shell/www restores the fallback).
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isCurrent, sourceHash, writeStamp } from './web-stamp.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPO = path.resolve(ROOT, '..');
const MOBILE = path.join(REPO, 'mobile');
const OUT = path.join(ROOT, 'www');

if (!fs.existsSync(path.join(MOBILE, 'package.json'))) {
  throw new Error(`no Expo app at ${MOBILE}`);
}

if (process.argv.includes('--if-changed') && isCurrent(REPO, OUT)) {
  console.log('[build:web] www/ is from the current code');
  process.exit(0);
}
const sources = sourceHash(REPO);

// The embedded Node agent lives in www/nodejs/ and must survive: expo export
// clears its --output-dir, so move the agent aside, export, then restore it.
const NODEJS = path.join(OUT, 'nodejs');
const STASH = path.join(ROOT, '.nodejs-stash');
fs.rmSync(STASH, { recursive: true, force: true });
if (fs.existsSync(NODEJS)) fs.renameSync(NODEJS, STASH);

// From an empty cache, and without the setting that points a trial at another sending service:
// the cache keeps such an address from an earlier export, and an app built with it can't register.
const env = { ...process.env, CI: '1', EXPO_OFFLINE: '1', EXPO_NO_TELEMETRY: '1' };
delete env.EXPO_PUBLIC_PUSH_SERVICE;

console.log('[build:web] exporting the Expo web app ->', path.relative(REPO, OUT));
try {
  execFileSync('npx', ['expo', 'export', '--platform', 'web', '--output-dir', path.relative(MOBILE, OUT), '--clear'], {
    cwd: MOBILE,
    stdio: 'inherit',
    env,
  });
} finally {
  if (fs.existsSync(STASH)) fs.renameSync(STASH, NODEJS);
}

const index = path.join(OUT, 'index.html');
if (!fs.existsSync(index)) throw new Error('expo export produced no index.html');
// On a phone the app draws behind the status bar and the home bar, and keeps clear of them itself (`edge` in mobile/src/theme.ts).
const page = fs.readFileSync(index, 'utf8');
const covering = page.replace(/(<meta name="viewport" content="[^"]*)"/, '$1, viewport-fit=cover"');
if (covering === page) throw new Error('index.html has no viewport to extend');
fs.writeFileSync(index, covering);
// 11434 is the example for a model on the organization's own computer.
const JS = path.join(OUT, '_expo/static/js/web');
for (const f of fs.readdirSync(JS)) {
  const own = fs.readFileSync(path.join(JS, f), 'utf8').match(/https?:\/\/(?:localhost|127\.0\.0\.1):(?!11434\b)\d+/);
  if (own) throw new Error(`the app would talk to ${own[0]}, an address on this computer (${f})`);
}
writeStamp(REPO, OUT, sources);
console.log('[build:web] done — www/ holds the Expo app + www/nodejs/ (the agent). Rebuild: npm run android:build');
