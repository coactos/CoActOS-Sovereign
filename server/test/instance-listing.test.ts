/** An org can opt in to the public instance directory and de-publish (server side). */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { deviceWithVta } from '../scripts/device-sim.ts';
import { startInstance, type RunningInstance } from './helpers.ts';
import { InstanceListingService } from '../src/directory/instance-listing-service.ts';
import { readSecret } from '../src/secrets.ts';
import { verifyInstanceListing, type InstanceListingDescriptor } from '@coactos/client-core/instance-listing';

interface Captured {
  descriptor: InstanceListingDescriptor;
  signature: string;
  signerKey: string;
  listed: boolean;
}

async function startMockDirectory() {
  const captured: Captured[] = [];
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      try {
        const j = JSON.parse(body) as { descriptor: InstanceListingDescriptor; signature: string; signerKey: string };
        captured.push({ descriptor: j.descriptor, signature: j.signature, signerKey: j.signerKey, listed: j.descriptor.listed });
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end('{"ok":true}');
      } catch {
        res.writeHead(400, { 'content-type': 'application/json' });
        res.end('{"error":"bad json"}');
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${port}`, captured, close: () => new Promise<void>((resolve) => server.close(() => resolve())) };
}

let inst: RunningInstance;
let dir: Awaited<ReturnType<typeof startMockDirectory>>;
let token: string;

before(async () => {
  dir = await startMockDirectory();
  inst = await startInstance('org.example.com', { directoryUrl: dir.url });
  const ada = await deviceWithVta('Ada Lovelace');
  const link = await inst.setupLink('Acme Co-op');
  await ada.client.useLink(link, 'Ada Lovelace');
  token = await ada.client.accessToken(inst.url);
});

after(async () => {
  await inst.close();
  await dir.close();
});

test('an admin can publish and de-publish the org directory listing', async () => {
  const beforeView = await (await fetch(`${inst.url}/api/v1/org/directory-listing`, { headers: { authorization: `Bearer ${token}` } })).json() as { listed: boolean };
  assert.equal(beforeView.listed, false);

  const pub = await fetch(`${inst.url}/api/v1/org/directory-listing`, { method: 'POST', headers: { authorization: `Bearer ${token}` } });
  assert.equal(pub.status, 200);
  assert.equal(((await pub.json()) as { listed: boolean }).listed, true);

  assert.equal(dir.captured.length, 1);
  const c = dir.captured[0];
  assert.equal(c.listed, true);
  assert.equal(c.descriptor.orgName, 'Acme Co-op');
  assert.equal(c.descriptor.domain, 'org.example.com');
  assert.equal(verifyInstanceListing(c.descriptor, c.signature), true);
  const about = await (await fetch(`${inst.url}/.well-known/coactos`)).json() as Record<string, unknown>;
  assert.deepEqual([about.vtnDid, about.issuerDid, about.domain, about.publicUrl],
    [c.descriptor.orgDid, c.descriptor.issuerDid, c.descriptor.domain, c.descriptor.publicUrl], 'the server vouches for its own listing');

  const del = await fetch(`${inst.url}/api/v1/org/directory-listing`, { method: 'DELETE', headers: { authorization: `Bearer ${token}` } });
  assert.equal(del.status, 200);
  assert.equal(dir.captured.length, 2);
  assert.equal(dir.captured[1].listed, false);
  assert.equal(verifyInstanceListing(dir.captured[1].descriptor, dir.captured[1].signature), true);
});

test('listing requires a signed-in member', async () => {
  const anon = await fetch(`${inst.url}/api/v1/org/directory-listing`, { method: 'POST' });
  assert.equal(anon.status, 401);
});

test('a listed org tells the directory when its listing changes, and only then', async () => {
  const auth = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
  const listing = new InstanceListingService({
    db: inst.env.db, trust: inst.env.trust, publicUrl: inst.url,
    keySecret: readSecret(inst.env.secretsDir, 'community_key_secret'), directoryUrl: dir.url,
  });
  const put = async (path: string, body: unknown) =>
    assert.equal((await fetch(`${inst.url}/api/v1/org/${path}`, { method: 'PUT', headers: auth, body: JSON.stringify(body) })).status, 200);
  const last = () => dir.captured.at(-1)!.descriptor;

  let sent = dir.captured.length;
  assert.equal(await listing.refresh(), false, 'an org that is not listed sends nothing');
  assert.equal(dir.captured.length, sent);

  assert.equal((await fetch(`${inst.url}/api/v1/org/directory-listing`, { method: 'POST', headers: auth, body: '{}' })).status, 200);
  assert.equal(last().memberCount, 1);

  assert.equal(await listing.refresh(), true, 'after a restart the directory is told once more');
  sent = dir.captured.length;
  assert.equal(await listing.refresh(), false);
  assert.equal(dir.captured.length, sent);

  await put('landing', { description: 'We sing.', joinButton: 'apply' });
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  await put('logo', { data: png, mime: 'image/png' });
  assert.equal(await listing.refresh(), true);
  assert.equal(last().description, 'We sing.');
  assert.equal(last().joinButton, 'apply');
  assert.match(last().logoUrl!, /\/org-logo\?v=[0-9a-f]{12}$/);
  assert.equal((await fetch(last().logoUrl!)).status, 200);
  assert.equal(verifyInstanceListing(last(), dir.captured.at(-1)!.signature), true);

  await put('landing', { description: 'We sing.', hideDescription: true, joinButton: 'none', showMembers: false });
  assert.equal(await listing.refresh(), true);
  assert.equal(last().memberCount, undefined, 'a hidden member count stays hidden');
  assert.equal(last().description, undefined);

  assert.equal((await fetch(`${inst.url}/api/v1/org/directory-listing`, { method: 'DELETE', headers: { authorization: `Bearer ${token}` } })).status, 200);
  assert.equal(await listing.refresh(), false);
  assert.equal(last().listed, false);
});
