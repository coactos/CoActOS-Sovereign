// Guards the single-source-of-truth version: the VERSION constant in
// client-core/src/version.ts must match the root package.json version.
// Run in CI (and locally) via `npm run check:version`.
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

const rootPkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const src = readFileSync(new URL('../client-core/src/version.ts', import.meta.url), 'utf8');
const match = src.match(/export const VERSION = '([^']+)'/);

if (!match) {
  console.error('check-version: could not find `export const VERSION` in client-core/src/version.ts');
  process.exit(1);
}

if (match[1] !== rootPkg.version) {
  console.error(`check-version: version mismatch — client-core/src/version.ts=${match[1]} vs package.json=${rootPkg.version}`);
  process.exit(1);
}

// Admins read this before they update, and it says whether that is urgent.
const entry = JSON.parse(readFileSync(new URL('../releases.json', import.meta.url), 'utf8')).find((r) => r.version === match[1]);
if (!entry || !entry.date || typeof entry.security !== 'boolean' || !entry.notes?.length) {
  console.error(`check-version: releases.json needs an entry for ${match[1]} with date, security and notes`);
  process.exit(1);
}

// People are told about a newer app only up to NEWEST_APP, so a release that changes the app has to raise it.
// Needs the tags, and says nothing between releases, while VERSION is still the one that is out.
const newestApp = src.match(/export const NEWEST_APP = '([^']+)'/)?.[1];
const git = (...args) => spawnSync('git', args, { cwd: new URL('..', import.meta.url), encoding: 'utf8' });
const out = (v) => git('rev-parse', '-q', '--verify', `refs/tags/v${v}`).status === 0;
if (newestApp !== match[1] && !out(match[1]) && out(newestApp)) {
  const changed = git('diff', '--name-only', `v${newestApp}`, '--', 'mobile/src', 'mobile/assets', 'mobile/package.json', 'app-core/src', 'vta-core/src', 'device-shell').stdout.trim();
  if (changed) {
    console.error(`check-version: the app changed since ${newestApp}, so set NEWEST_APP to ${match[1]} in client-core/src/version.ts:\n${changed}`);
    process.exit(1);
  }
}

console.log(`check-version: ${match[1]} OK`);