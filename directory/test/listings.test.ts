import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DidPeer4Method } from '@p2p-trust-stack/core/did/did-peer4-method.js';
import {
  INSTANCE_LISTING_DESCRIPTOR,
  signInstanceListing,
  type InstanceListingDescriptor,
} from '@coactos/client-core/instance-listing';
import { openDb } from '../src/db.ts';
import { buildApp as build } from '../src/app.ts';
import { askInstance, isInstanceUrl, isPublicAddress, type InstanceIdentity } from '../src/instance.ts';

/** What the servers at these addresses say about themselves. */
const servers = new Map<string, InstanceIdentity>();
const buildApp = (db: ReturnType<typeof openDb>) => build(db, {
  ask: async (url) => servers.get(url) ?? Promise.reject(new Error('nobody there')),
});
const running = (d: InstanceListingDescriptor, more: Partial<InstanceIdentity> = {}) =>
  servers.set(d.publicUrl, { domain: d.domain, vtnDid: d.orgDid, issuerDid: d.issuerDid, ...more });


function makeDescriptor(issuer: { did: string }, overrides: Partial<InstanceListingDescriptor> = {}): InstanceListingDescriptor {
  return {
    v: INSTANCE_LISTING_DESCRIPTOR,
    orgDid: 'did:peer:4:org',
    issuerDid: issuer.did,
    orgName: 'Acme Co-op',
    domain: 'acme.coactos.com',
    publicUrl: 'https://acme.coactos.com',
    listed: true,
    listedAt: new Date().toISOString(),
    ...overrides,
  };
}

test('the directory verifies, lists and de-publishes pushed listings', async () => {
  const db = openDb(':memory:');
  const app = buildApp(db);
  const issuer = await new DidPeer4Method().create();
  const keyB64 = Buffer.from(issuer.signingKeyPair.publicKey).toString('base64');

  // No descriptor → rejected.
  const missing = await app.inject({ method: 'POST', url: '/api/v1/listings', payload: {} });
  assert.equal(missing.statusCode, 400);

  // A valid descriptor with a signature by a different key → rejected.
  const desc = makeDescriptor(issuer);
  const otherKey = (await new DidPeer4Method().create()).signingKeyPair.secretKey;
  const forged = signInstanceListing(desc, otherKey);
  const rejected = await app.inject({ method: 'POST', url: '/api/v1/listings', payload: { descriptor: desc, signature: forged, signerKey: keyB64 } });
  assert.equal(rejected.statusCode, 401);

  // Correctly signed → stored and listed.
  running(desc);
  const sig = signInstanceListing(desc, issuer.signingKeyPair.secretKey);
  const published = await app.inject({ method: 'POST', url: '/api/v1/listings', payload: { descriptor: desc, signature: sig, signerKey: keyB64 } });
  assert.equal(published.statusCode, 200);

  const list1 = (await app.inject({ method: 'GET', url: '/api/v1/directory' })).json() as { orgs: Array<{ orgDid: string }> };
  assert.equal(list1.orgs.length, 1);
  assert.equal(list1.orgs[0].orgDid, desc.orgDid);

  // De-publish (listed: false) removes it.
  const off = { ...desc, listed: false, listedAt: new Date().toISOString() };
  const offSig = signInstanceListing(off, issuer.signingKeyPair.secretKey);
  const removed = await app.inject({ method: 'POST', url: '/api/v1/listings', payload: { descriptor: off, signature: offSig, signerKey: keyB64 } });
  assert.equal(removed.statusCode, 200);

  const list2 = (await app.inject({ method: 'GET', url: '/api/v1/directory' })).json() as { orgs: unknown[] };
  assert.equal(list2.orgs.length, 0);

  // The HTML index renders and links to the org.
  const html = (await app.inject({ method: 'GET', url: '/' })).body;
  assert.match(html, /No organizations listed yet/);

  await app.close();
  db.close();
});

test('healthz reports the version', async () => {
  const db = openDb(':memory:');
  const app = buildApp(db);
  const h = (await app.inject({ method: 'GET', url: '/healthz' })).json() as { ok: boolean; version: string };
  assert.equal(h.ok, true);
  assert.equal(typeof h.version, 'string');
  await app.close();
  db.close();
});

test('the HTML index renders a listing panel', async () => {
  const db = openDb(':memory:');
  const app = buildApp(db);
  const issuer = await new DidPeer4Method().create();
  const keyB64 = Buffer.from(issuer.signingKeyPair.publicKey).toString('base64');
  const desc = makeDescriptor(issuer, {
    description: 'A cooperative that builds software together.',
    joinButton: 'apply',
    logoUrl: 'https://acme.coactos.com/org-logo',
  });
  running(desc);
  const sig = signInstanceListing(desc, issuer.signingKeyPair.secretKey);
  await app.inject({ method: 'POST', url: '/api/v1/listings', payload: { descriptor: desc, signature: sig, signerKey: keyB64 } });

  const html = (await app.inject({ method: 'GET', url: '/' })).body as string;
  assert.match(html, /Acme Co-op/);
  assert.match(html, /A cooperative that builds software together/);
  assert.match(html, /Apply/);
  assert.match(html, /acme\.coactos\.com\/org-logo/);
  await app.close();
  db.close();
});

async function publish(app: ReturnType<typeof buildApp>, overrides: Partial<InstanceListingDescriptor>) {
  const issuer = await new DidPeer4Method().create();
  const domain = `${encodeURIComponent(overrides.orgName!).replace(/\W/g, '').toLowerCase()}.example`;
  const desc = makeDescriptor(issuer, { orgDid: `did:peer:4:${overrides.orgName}`, domain, publicUrl: `https://${domain}`, ...overrides });
  running(desc);
  const res = await app.inject({
    method: 'POST', url: '/api/v1/listings',
    payload: { descriptor: desc, signature: signInstanceListing(desc, issuer.signingKeyPair.secretKey) },
  });
  assert.equal(res.statusCode, 200);
}

test('organizations are listed by name from A to Z, with members and a join button', async () => {
  const db = openDb(':memory:');
  const app = buildApp(db);
  await publish(app, { orgName: 'Zebra Choir', joinButton: 'join', memberCount: 1 });
  await publish(app, { orgName: 'apple Growers', memberCount: 1200 });
  await publish(app, { orgName: 'Élan', joinButton: 'none' });
  const html = (await app.inject({ method: 'GET', url: '/' })).body;
  const at = ['apple Growers', 'Élan', 'Zebra Choir'].map((n) => html.indexOf(`>${n}</a>`));
  assert.ok(at[0] > 0 && at[0] < at[1] && at[1] < at[2], String(at));
  assert.match(html, />1 member</);
  assert.match(html, />1,200 members</);
  assert.equal(html.match(/class="members"/g)?.length, 2, 'no count when the organization sends none');
  assert.equal(html.match(/class="btn"/g)?.length, 1);
  assert.equal(html.match(/src="\/placeholder\.svg"/g)?.length, 3, 'the landscape stands in for a missing picture');
  assert.match(html, /href="https:\/\/zebra20choir\.example\/join"/);
  await app.close();
  db.close();
});

test('a listing cannot bring its own markup or script links', async () => {
  const db = openDb(':memory:');
  const app = buildApp(db);
  await publish(app, { orgName: '<b>"Bad"</b>', logoUrl: 'javascript:alert(2)', joinButton: 'join', memberCount: '<i>9</i>' as unknown as number });
  const html = (await app.inject({ method: 'GET', url: '/' })).body;
  assert.doesNotMatch(html, /javascript:|<b>|<i>/);
  await app.close();
  db.close();
});

test('the logo and tab icons are served', async () => {
  const db = openDb(':memory:');
  const app = buildApp(db);
  for (const name of ['logo.png', 'favicon.png', 'icon.png']) {
    const res = await app.inject({ method: 'GET', url: `/${name}` });
    assert.equal(res.statusCode, 200);
    assert.equal(res.headers['content-type'], 'image/png');
  }
  const scene = await app.inject({ method: 'GET', url: '/placeholder.svg' });
  assert.match(String(scene.headers['content-type']), /^image\/svg\+xml/);
  assert.match(scene.body, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
  await app.close();
  db.close();
});

async function identity() {
  const issuer = await new DidPeer4Method().create();
  return { did: issuer.did, key: issuer.signingKeyPair.secretKey };
}

test('only the organization at an address can list it, change it or withdraw it', async () => {
  servers.clear();
  const db = openDb(':memory:');
  const app = buildApp(db);
  const send = async (who: { did: string; key: Uint8Array }, over: Partial<InstanceListingDescriptor> = {}) => {
    const d = makeDescriptor(who, over);
    return { d, status: (await app.inject({ method: 'POST', url: '/api/v1/listings', payload: { descriptor: d, signature: signInstanceListing(d, who.key) } })).statusCode };
  };
  const names = async () => ((await app.inject({ method: 'GET', url: '/api/v1/directory' })).json() as { orgs: Array<{ orgName: string }> }).orgs.map((o) => o.orgName);
  const own = await identity();
  const stranger = await identity();

  assert.equal((await send(own)).status, 422, 'nobody answers at the address');
  running(makeDescriptor(own));
  assert.equal((await send(stranger)).status, 403, 'signed by someone else');
  assert.equal((await send(stranger, { orgDid: 'did:peer:4:other' })).status, 403, 'another organization at that address');
  for (const publicUrl of ['http://acme.coactos.com', 'https://acme.coactos.com/x', 'https://acme.coactos.com:8443', 'https://127.0.0.1', 'javascript:alert(1)']) {
    assert.equal((await send(own, { publicUrl })).status, 400, publicUrl);
  }
  assert.deepEqual(await names(), []);

  assert.equal((await send(own)).status, 200);
  servers.clear();
  assert.equal((await send(own, { orgName: 'Acme' })).status, 200, 'a known organization changes its entry without being asked again');
  assert.equal((await send(own, { publicUrl: 'https://elsewhere.example', domain: 'elsewhere.example' })).status, 422, 'a new address is checked');

  // A server from before 1.0.19 doesn't say what it signs with: then the first signer stays.
  running(makeDescriptor(own), { issuerDid: undefined });
  assert.equal((await send(stranger, { orgName: 'Taken' })).status, 403);
  assert.equal((await send(stranger, { listed: false })).status, 403);
  assert.deepEqual(await names(), ['Acme']);

  // An old listing sent again.
  assert.equal((await send(own, { listedAt: new Date(Date.now() - 60_000).toISOString(), listed: false })).status, 409);
  assert.equal((await send(own, { listedAt: '2026-01-01T00:00:00.000Z' })).status, 409);
  assert.equal((await send(own, { listedAt: 'soon' })).status, 409);
  assert.deepEqual(await names(), ['Acme']);

  // Set up from scratch at the same address: one entry, the new one.
  const again = await identity();
  running(makeDescriptor(again, { orgDid: 'did:peer:4:again' }));
  assert.equal((await send(again, { orgDid: 'did:peer:4:again', orgName: 'Acme again' })).status, 200);
  assert.deepEqual(await names(), ['Acme again']);
  await app.close();
  db.close();
});

test('the directory only connects to servers on the public internet', async () => {
  for (const a of ['127.0.0.1', '10.1.2.3', '172.18.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '::1', '::ffff:127.0.0.1', '::ffff:7f00:1', 'fe80::1', 'fd00::1', '64:ff9b::7f00:1', '2002:7f00:1::', 'nonsense']) {
    assert.equal(isPublicAddress(a), false, a);
  }
  for (const a of ['1.1.1.1', '104.16.0.1', '2606:4700::1111']) assert.equal(isPublicAddress(a), true, a);
  assert.equal(isInstanceUrl('https://org.example.com'), true);
  assert.equal(isInstanceUrl('https://user@org.example.com'), false);
  await assert.rejects(askInstance('https://localhost'), /not a public address/);
});
