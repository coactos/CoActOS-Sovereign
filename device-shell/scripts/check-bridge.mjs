#!/usr/bin/env node
/**
 * Static check: every op the WebView sends (mobile/src/agent.ts `request('op')`)
 * has a Node handler in www/nodejs/index.js. Replies are id-correlated and
 * handled generically by the bridge, so there is no per-event `case` list left
 * to verify — the old fallback `www/main.js` is replaced by the Expo bundle.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPO = path.resolve(ROOT, '..');
const agent = path.join(REPO, 'mobile', 'src', 'agent.ts');
const main = fs.existsSync(agent) ? fs.readFileSync(agent, 'utf8') : '';
const node = fs.readFileSync(path.join(ROOT, 'www', 'nodejs', 'index.js'), 'utf8');

const uniq = (arr) => [...new Set(arr)];
const sent = uniq([...main.matchAll(/request(?:<[^>]*>)?\(\s*'([^']+)'/g)].map((m) => m[1]));
const handled = uniq([...node.matchAll(/(?:channel\.)?on\(\s*'([^']+)'/g)].map((m) => m[1]));

let failed = false;
for (const e of sent) {
  if (!handled.includes(e)) { console.error(`✖ WebView sends '${e}' but Node has no channel.on('${e}')`); failed = true; }
}

if (failed) process.exit(1);
console.log(`bridge OK — sent=[${sent.join(', ')}] handled=[${handled.join(', ')}]`);
