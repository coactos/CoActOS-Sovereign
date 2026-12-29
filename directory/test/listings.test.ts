import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DidPeer4Method } from '@p2p-trust-stack/core/did/did-peer4-method.js';
import {
  INSTANCE_LISTING_DESCRIPTOR,
  signInstanceListing,
  type InstanceListingDescriptor,
} from '@coactos/client-core/instance-listing';
import { openDb } from '../src/db.ts';
import { buildApp } from '../src/app.ts';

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
  const desc = makeDescriptor(issuer, { orgDid: `did:peer:4:${overrides.orgName}`, ...overrides });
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
  assert.match(html, /href="https:\/\/acme\.coactos\.com\/join"/);
  await app.close();
  db.close();
});

test('a listing cannot bring its own markup or script links', async () => {
  const db = openDb(':memory:');
  const app = buildApp(db);
  await publish(app, { orgName: '<b>"Bad"</b>', publicUrl: 'javascript:alert(1)', logoUrl: 'javascript:alert(2)', joinButton: 'join', memberCount: '<i>9</i>' as unknown as number });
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
