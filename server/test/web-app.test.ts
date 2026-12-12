/** The instance serves the web app at its own domain, next to the API and setup pages. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deviceWithVta } from '../scripts/device-sim.ts';
import { startInstance, type RunningInstance } from './helpers.ts';

let inst: RunningInstance;
let webDir: string;
const html = (path: string) => fetch(`${inst.url}${path}`, { headers: { accept: 'text/html' }, redirect: 'manual' });

before(async () => {
  webDir = mkdtempSync(join(tmpdir(), 'coactos-web-'));
  mkdirSync(join(webDir, '_expo/static/js/web'), { recursive: true });
  writeFileSync(join(webDir, 'index.html'), '<!doctype html><title>CoActOS web</title>');
  writeFileSync(join(webDir, '_expo/static/js/web/index-abc.js'), 'console.log(1)');
  inst = await startInstance('web.example.com', { webDir });
});
after(async () => {
  await inst.close();
  rmSync(webDir, { recursive: true, force: true });
});

test('before setup, the root goes to /setup', async () => {
  const r = await html('/');
  assert.equal(r.status, 302);
  assert.equal(r.headers.get('location'), '/setup');
});

test('after setup, the root serves the org landing page; client routes serve the web app', async () => {
  const ada = await deviceWithVta('Ada');
  await ada.client.useLink(await inst.setupLink('Web Co-op'), 'Ada');

  // `/` is the public org landing page (server-rendered), with a "Log in" link.
  const root = await html('/');
  assert.equal(root.status, 200);
  const body = await root.text();
  assert.match(body, /Web Co-op/);
  assert.match(body, /Log in/);
  assert.match(body, /href="\/link"/);
  assert.doesNotMatch(body, /CoActOS web/);

  // Client-side routes still serve the web app shell.
  for (const path of ['/link', '/org/https%3A%2F%2Fweb.example.com/members']) {
    const r = await html(path);
    assert.equal(r.status, 200, path);
    assert.match(await r.text(), /CoActOS web/, path);
    assert.equal(r.headers.get('cache-control'), 'no-cache', path);
  }
});

test('hashed bundles are cached; API and non-HTML misses stay JSON 404s', async () => {
  const js = await fetch(`${inst.url}/_expo/static/js/web/index-abc.js`);
  assert.equal(js.status, 200);
  assert.match(js.headers.get('cache-control') ?? '', /immutable/);
  const api = await html('/api/v1/nope');
  assert.equal(api.status, 404);
  assert.deepEqual(await api.json(), { error: 'Not found' });
  assert.equal((await fetch(`${inst.url}/org/x`, { headers: { accept: 'application/json' } })).status, 404);
  assert.equal((await fetch(`${inst.url}/.well-known/coactos`)).status, 200);
});
