#!/usr/bin/env node
/**
 * Static check: every event the WebView sends has a Node handler, and every Node
 * terminal event the UI renders is actually emitted. (Same idea as
 * agent-app-mobile/scripts/check-bridge.mjs.) Cheap, no runtime needed.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const main = fs.readFileSync(path.join(ROOT, 'www', 'main.js'), 'utf8');
const node = fs.readFileSync(path.join(ROOT, 'www', 'nodejs', 'index.js'), 'utf8');

const uniq = (arr) => [...new Set(arr)];
const sent = uniq([...main.matchAll(/send\(\s*'([^']+)'/g)].map((m) => m[1]));
const handled = uniq([...node.matchAll(/channel\.on\(\s*'([^']+)'/g)].map((m) => m[1]));
const emitted = uniq([...node.matchAll(/send\(\s*'([^']+)'/g)].map((m) => m[1]));
const rendered = uniq([...main.matchAll(/case\s*'([^']+)'/g)].map((m) => m[1]));

let failed = false;
for (const e of sent) if (!handled.includes(e)) { console.error(`✖ WebView sends '${e}' but Node has no channel.on('${e}')`); failed = true; }
// 'error' is terminal; 'ready' is a plugin-level event the UI handles via addListener('ready').
const PLUGIN_EVENTS = ['error', 'ready'];
for (const e of emitted) if (!PLUGIN_EVENTS.includes(e) && !rendered.includes(e)) { console.error(`✖ Node emits '${e}' but the WebView has no case '${e}'`); failed = true; }

if (failed) process.exit(1);
console.log(`bridge OK — sent=[${sent.join(', ')}] handled=[${handled.join(', ')}] emitted=[${emitted.join(', ')}]`);
