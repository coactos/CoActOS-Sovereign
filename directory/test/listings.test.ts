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