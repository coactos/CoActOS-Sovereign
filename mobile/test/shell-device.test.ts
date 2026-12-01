/**
 * The shell's device object is a **cast**: `device.web.ts` hands the screens
 * `shellAgentHost()` *as if* it were the phone's `EmbeddedVtaLayer`, and nothing checks that
 * it is. So a screen that calls a method the shell host does not implement gets a naked
 * `TypeError` on a device — `d.vta.exportSeedPhrase is not a function` did exactly that, and
 * left the app sitting on its error screen. Two checks, both static, in the suite that
 * actually runs (`device-shell/scripts/check-bridge.mjs` covers the wider op surface by
 * hand):
 *
 *  1. every `.vta.<method>` the UI calls exists on `ShellAgentHost`;
 *  2. every bridge op that host sends has a handler in the embedded agent.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const MOBILE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(MOBILE, 'src');
const AGENT = path.resolve(MOBILE, '..', 'device-shell', 'www', 'nodejs');

const read = (file: string): string => fs.readFileSync(file, 'utf8');
const sources = (dir: string): string[] =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return sources(full);
    return /\.tsx?$/.test(entry.name) ? [full] : [];
  });
const names = (text: string, re: RegExp): Set<string> => new Set([...text.matchAll(re)].map((m) => m[1]));

test('every host method the screens call is implemented by the shell host', () => {
  const shellHost = read(path.join(SRC, 'shell-host.ts'));
  const implemented = names(shellHost, /^ {2}(?:async )?([a-zA-Z]+)\(/gm);

  const used = new Set<string>();
  for (const file of sources(SRC)) for (const one of names(read(file), /\.vta\.([a-zA-Z]+)/g)) used.add(one);

  assert.ok(used.size >= 5, `expected the screens to use the host at all (saw ${used.size})`);
  assert.ok(implemented.size >= 5, `expected ShellAgentHost to implement the contract (saw ${implemented.size})`);
  assert.deepEqual(
    [...used].filter((one) => !implemented.has(one)),
    [],
    'a screen calls a host method the shell does not implement — it would throw on the device',
  );
});

test('the connection/space queries reply through the correlated (id-matched) bridge', () => {
  // These were registered only as legacy `channel.on` handlers whose replies carry no `id`,
  // so the WebView dropped them and the calls hung (the missing-connection-QR bug). A handler
  // registered via the request/response helper (`on`/`von`/`aon`, not `channel.on`) is what
  // actually resolves a `request('…')` — pin that here.
  const correlated = ['index.js', 'vta.js', 'app.js'].flatMap((file) => [
    ...names(read(path.join(AGENT, file)), /(?:von|aon|(?<![a-zA-Z.])on)\(\s*'([^']+)'/g),
  ]);
  const required = new Set([
    'oobi', 'oobiShort', 'relationshipsList', 'relationshipsConnect', 'relationshipsGet',
    'communitiesList', 'credentialInvitations', 'credentialAcceptInvitation',
  ]);
  assert.deepEqual(
    [...required].filter((op) => !correlated.includes(op)),
    [],
    'a trust query is only registered uncorrelated — it would hang on the device',
  );
});

test('every op the shell host sends has a handler in the embedded agent', () => {
  const sent = names(read(path.join(SRC, 'shell-host.ts')), /request[^(]*\(\s*'([^']+)'/g);
  const handled = new Set(
    ['index.js', 'vta.js', 'app.js'].flatMap((file) => [
      ...names(read(path.join(AGENT, file)), /(?:\bvon|(?:channel\.)?on)\(\s*'([^']+)'/g),
    ]),
  );

  assert.ok(sent.has('vta.exportSeedPhrase'), 'the recovery phrase op is the one that was missing');
  assert.deepEqual(
    [...sent].filter((op) => !handled.has(op)),
    [],
    'the UI sends an op the agent does not register — it would hang or fail on the device',
  );
});
