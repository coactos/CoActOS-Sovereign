import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DidPeer4Method } from '@p2p-trust-stack/core/did/did-peer4-method.js';
import {
  INSTANCE_LISTING_DESCRIPTOR,
  instanceIssuerPublicKey,
  serializeInstanceListing,
  signInstanceListing,
  verifyInstanceListing,
  type InstanceListingDescriptor,
} from '../src/instance-listing.ts';

test('an instance listing signed by its C-DID verifies; tampering and a bad DID do not', async () => {
  const issuer = await new DidPeer4Method().create();
  const descriptor: InstanceListingDescriptor = {
    v: INSTANCE_LISTING_DESCRIPTOR,
    orgDid: 'did:peer:4:example-org',
    issuerDid: issuer.did,
    orgName: 'Acme Co-op',
    domain: 'acme.coactos.com',
    publicUrl: 'https://acme.coactos.com',
    listed: true,
    listedAt: new Date().toISOString(),
  };

  const signature = signInstanceListing(descriptor, issuer.signingKeyPair.secretKey);
  assert.equal(verifyInstanceListing(descriptor, signature), true);

  // The cited public key is recoverable from the DID alone.
  assert.equal(instanceIssuerPublicKey(descriptor), Buffer.from(issuer.signingKeyPair.publicKey).toString('base64'));

  // Any change breaks it.
  assert.equal(verifyInstanceListing({ ...descriptor, orgName: 'Evil' }, signature), false);
  assert.equal(verifyInstanceListing({ ...descriptor, listed: false }, signature), false);
  assert.equal(verifyInstanceListing({ ...descriptor, v: 'coactos-space-listing/v1' as never }, signature), false);

  // A signature by someone else does not verify against this DID.
  const other = await new DidPeer4Method().create();
  const forged = signInstanceListing(descriptor, other.signingKeyPair.secretKey);
  assert.equal(verifyInstanceListing(descriptor, forged), false);
});

test('serializeInstanceListing is the canonical signing bytes', () => {
  const d: InstanceListingDescriptor = {
    v: INSTANCE_LISTING_DESCRIPTOR,
    orgDid: 'did:peer:4:x',
    issuerDid: 'did:peer:4:y',
    orgName: 'N',
    domain: 'n.example.com',
    publicUrl: 'https://n.example.com',
    listed: true,
    listedAt: '2026-01-01T00:00:00.000Z',
  };
  assert.equal(serializeInstanceListing(d), JSON.stringify(d));
});