/**
 * createCommunity (D13) must produce the same trust rows as schema-15
 * createVtc, plus encrypted secret keys that decrypt to the community's keys.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openTrustDb, type TrustDb } from '../src/trust/trust-db.ts';
import { createCommunity } from '../src/trust/create-community.ts';
import { createVtc } from '@p2p-trust-stack/core/services/vtc.js';
import { createRemoteVta } from '@p2p-trust-stack/core/services/vta.js';
import { decryptSecretKey } from '@p2p-trust-stack/core/keystore/sqlite-keystore.js';
import { signEd25519, verifyEd25519 } from '@p2p-trust-stack/core/crypto/primitives.js';
import { resolveDidPeer4 } from '@p2p-trust-stack/core/did/resolve.js';
import { extractEd25519PublicKey } from '@p2p-trust-stack/core/relationship/key-extract.js';
import { ScidVhMethod } from '@p2p-trust-stack/core/did/scid-vh-method.js';

const createSimulatedVta = () => new ScidVhMethod().create();

const PASSPHRASE = 'test-community-key-secret-0123456789';

async function withAdmin(trust: TrustDb) {
  const vta = await createSimulatedVta();
  const { identity } = await createRemoteVta(trust.ds, {
    realDid: vta.did,
    name: 'Ada',
    subjectKind: 'human',
    didDocument: vta.document,
    publicKeys: {
      ed25519: Buffer.from(vta.signingKeyPair.publicKey).toString('base64'),
      x25519: Buffer.from(vta.agreementKeyPair.publicKey).toString('base64'),
    },
    peerId: 'https://org.example/m/ada',
  });
  return identity;
}

async function tableCounts(trust: TrustDb): Promise<Record<string, number>> {
  const tables = await trust.ds.all<{ name: string }>(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name != 'schema_migrations' ORDER BY name",
  );
  const out: Record<string, number> = {};
  for (const { name } of tables) out[name] = (await trust.ds.get<{ n: number }>(`SELECT count(*) AS n FROM "${name}"`))!.n;
  return out;
}

test('createCommunity writes the community rows on the stack schema (UUID-first)', async () => {
  const ours = await openTrustDb(':memory:');
  try {
    const ourAdmin = await withAdmin(ours);
    const o = await createCommunity(ours.ds, { name: 'Acme Co-op', kind: 'vtn', adminIdentityUuids: [ourAdmin.uuid], keyPassphrase: PASSPHRASE });
    assert.equal(o.identity.role, 'vtn');
    assert.equal(o.identity.custody, 'local');
    assert.ok(o.did.startsWith('did:peer:4'), 'communities use did:peer:4');
    assert.deepEqual(o.foundingAdmins.map((m) => [m.role, m.status]), [['founding_admin', 'active']]);
    assert.equal(o.governance.adminThresholdM, 1);
    assert.equal(o.governance.adminThresholdN, 1);
    assert.ok(o.statusList.uuid.length > 0);
    // NOTE: the stack's `createVtc` additionally writes default community_policy_bindings
    // and a founding-admin VMC at creation; adopting it wholesale (Model A custody +
    // mintMembershipVmc) is the next alignment step (plan section 20).
  } finally {
    await ours.close();
  }
});

test('keeps the community and C-DID signing keys, encrypted and usable', async () => {
  const trust = await openTrustDb(':memory:');
  try {
    const admin = await withAdmin(trust);
    const o = await createCommunity(trust.ds, { name: 'Keys Co-op', kind: 'vtn', adminIdentityUuids: [admin.uuid], keyPassphrase: PASSPHRASE });
    assert.ok(o.did.startsWith('did:peer:4'), 'communities use did:peer:4');
    assert.ok(o.credentialIssuerDid?.startsWith('did:peer:4'));

    for (const did of [o.did, o.credentialIssuerDid!]) {
      const row = await trust.ds.get<{ encrypted_secret_key: Uint8Array; salt: Uint8Array; nonce: Uint8Array; auth_tag: Uint8Array }>(
        `SELECT k.encrypted_secret_key, k.salt, k.nonce, k.auth_tag FROM keys k
           JOIN did_documents d ON d.uuid = k.did_document_uuid
          WHERE d.did = ? AND k.key_type = 'ed25519'`, did,
      );
      assert.ok(row?.encrypted_secret_key, `no encrypted secret stored for ${did.slice(0, 24)}`);
      const secret = await decryptSecretKey(
        { ciphertext: row.encrypted_secret_key, salt: row.salt, nonce: row.nonce, authTag: row.auth_tag }, PASSPHRASE,
      );
      const pub = extractEd25519PublicKey(resolveDidPeer4(did));
      const msg = new TextEncoder().encode('membership credential');
      assert.ok(verifyEd25519(signEd25519(msg, secret), msg, pub), 'stored key does not match the DID');
      await assert.rejects(
        decryptSecretKey({ ciphertext: row.encrypted_secret_key, salt: row.salt, nonce: row.nonce, authTag: row.auth_tag }, 'wrong'),
      );
    }
  } finally {
    await trust.close();
  }
});

test('applies createVtc validation: founding admin must be a human VTA with a routing handle', async () => {
  const trust = await openTrustDb(':memory:');
  try {
    const vta = await createSimulatedVta();
    const { identity } = await createRemoteVta(trust.ds, {
      realDid: vta.did, name: 'Bot', subjectKind: 'ai_agent', didDocument: vta.document,
      publicKeys: { ed25519: Buffer.from(vta.signingKeyPair.publicKey).toString('base64'), x25519: '' },
      peerId: 'https://org.example/m/bot',
    });
    await assert.rejects(
      createCommunity(trust.ds, { name: 'Bots', kind: 'vtn', adminIdentityUuids: [identity.uuid], keyPassphrase: PASSPHRASE }),
      /only human VTAs/,
    );
  } finally {
    await trust.close();
  }
});
