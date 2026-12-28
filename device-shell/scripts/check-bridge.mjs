#!/usr/bin/env node
/**
 * Static check: every op the WebView sends has a Node handler.
 *
 * There are two request/response surfaces over the Capacitor bridge:
 *   1. Agent surface      — mobile/src/agent.ts        → www/nodejs/index.js
 *   2. Path-A VTA surface — mobile/src/shell-host.ts   → www/nodejs/vta.js
 *
 * Replies are id-correlated and handled generically by the bridge, so there is no
 * per-event `case` list to verify — only that every op the UI sends is registered.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPO = path.resolve(ROOT, '..');

const SENDERS = [
  { label: 'agent', file: path.join(REPO, 'mobile', 'src', 'agent.ts') },
  { label: 'shell-host', file: path.join(REPO, 'mobile', 'src', 'shell-host.ts') },
  { label: 'personal-space', file: path.join(REPO, 'mobile', 'src', 'personal-space.ts') },
  { label: 'profile', file: path.join(REPO, 'mobile', 'src', 'profile.ts') },
  { label: 'connections', file: path.join(REPO, 'mobile', 'src', 'connections.ts') },
  { label: 'spaces', file: path.join(REPO, 'mobile', 'src', 'spaces.ts') },
  { label: 'backup', file: path.join(REPO, 'mobile', 'src', 'backup.ts') },
  { label: 'delete-identity', file: path.join(REPO, 'mobile', 'src', 'delete-identity.ts') },
];
const HANDLERS = [
  { label: 'agent-node', file: path.join(ROOT, 'www', 'nodejs', 'index.js') },
  { label: 'vta-layer', file: path.join(ROOT, 'www', 'nodejs', 'vta.js') },
  { label: 'app-layer', file: path.join(ROOT, 'www', 'nodejs', 'app.js') },
  { label: 'backup', file: path.join(ROOT, 'www', 'nodejs', 'backup.js') },
  { label: 'passphrase-key', file: path.join(ROOT, 'www', 'nodejs', 'passphrase-key.js') },
];

const read = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '');
const uniq = (arr) => [...new Set(arr)];

// The UI sends ops via `request('op', …)` (generics allowed): `request<…>('op'`.
const sentBy = {};
for (const { label, file } of SENDERS) {
  sentBy[label] = uniq([...read(file).matchAll(/request(?:<[^>]*>)?\(\s*'([^']+)'/g)].map((m) => m[1]));
}
// Node registers ops via `channel.on('op')`, the local `on('op')` helper, vta.js's `von('op')` or backup.js's `bon('op')`.
const handled = uniq(HANDLERS.flatMap(({ file }) =>
  [...read(file).matchAll(/(?:\b[vb]on|(?:channel\.)?on)\(\s*'([^']+)'/g)].map((m) => m[1])));

const sent = uniq(Object.values(sentBy).flat());

let failed = false;
for (const op of sent) {
  if (!handled.includes(op)) {
    const who = Object.entries(sentBy).filter(([, ops]) => ops.includes(op)).map(([l]) => l).join('+');
    console.error(`✖ WebView (${who}) sends '${op}' but no Node handler registers it`);
    failed = true;
  }
}

// Every agent file must be plain, parseable JavaScript — the embedded Node runs it
// raw, so a stray TypeScript `as`/type annotation is a hard SyntaxError on device.
for (const { label, file } of HANDLERS) {
  if (!file.endsWith('.js')) continue;
  const r = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
  if (r.status !== 0) {
    console.error(`✖ ${label} (${path.basename(file)}) is not valid JavaScript:\n${(r.stderr || r.stdout || '').trim()}`);
    failed = true;
  }
}

if (failed) process.exit(1);
const summary = Object.entries(sentBy).map(([l, ops]) => `${l}=[${ops.join(', ')}]`).join(' · ');
console.log(`bridge OK — sent: ${summary} · handlers: ${handled.length}`);

