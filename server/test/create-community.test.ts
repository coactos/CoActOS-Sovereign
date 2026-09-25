/**
 * createCommunity (D13) must produce the same trust rows as schema-15
 * createVtc, plus encrypted secret keys that decrypt to the community's keys.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openTrustDb, type TrustDb } from '../src/trust/trust-db.ts';
import { createCommunity } from '../src/trust/create-community.ts';
import { createVtc } from '../../src/services/vtc.ts';
import { createRemoteVta } from '../../src/services/vta.ts';
import { decryptSecretKey } from '../../src/keystore/sqlite-keystore.ts';
import { signEd25519, verifyEd25519 } from '../../src/crypto/primitives.ts';
import { resolveDidPeer4 } from '../../src/did/resolve.ts';
import { extractEd25519PublicKey } from '../../src/relationship/key-extract.ts';
import { ScidVhMethod } from '../../src/did/scid-vh-method.ts';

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

test('writes the same rows, table by table, as schema-15 createVtc', async () => {
  const ref = await openTrustDb(':memory:');
  const ours = await openTrustDb(':memory:');
  try {
    const refAdmin = await withAdmin(ref);
    const ourAdmin = await withAdmin(ours);
    const r = await createVtc(ref.ds, { name: 'Acme Co-op', kind: 'vtn', adminIdentityIds: [refAdmin.id] });
    const o = await createCommunity(ours.ds, { name: 'Acme Co-op', kind: 'vtn', adminIdentityIds: [ourAdmin.id], keyPassphrase: PASSPHRASE });

    assert.deepEqual(await tableCounts(ours), await tableCounts(ref));
    assert.equal(o.identity.role, r.identity.role);
    assert.equal(o.identity.custody, r.identity.custody);
    assert.deepEqual(o.foundingAdmins.map((m) => [m.role, m.status]), r.foundingAdmins.map((m) => [m.role, m.status]));
    assert.equal(o.governance.adminThresholdM, r.governance.adminThresholdM);
    const strip = (g: typeof o.governance) => {
      const p = JSON.parse(g.policyRules as unknown as string);
      delete p.adminUuids; delete p.adminVids;
      return p;
    };
    assert.deepEqual(strip(o.governance), strip(r.governance));
  } finally {
    await ref.close();
    await ours.close();
  }
});

test('keeps the community and C-DID signing keys, encrypted and usable', async () => {
  const trust = await openTrustDb(':memory:');
  try {
    const admin = await withAdmin(trust);
    const o = await createCommunity(trust.ds, { name: 'Keys Co-op', kind: 'vtn', adminIdentityIds: [admin.id], keyPassphrase: PASSPHRASE });
    assert.ok(o.did.startsWith('did:peer:4'), 'communities use did:peer:4');
    assert.ok(o.credentialIssuerDid?.startsWith('did:peer:4'));

    for (const did of [o.did, o.credentialIssuerDid!]) {
      const row = await trust.ds.get<{ encrypted_secret_key: Uint8Array; salt: Uint8Array; nonce: Uint8Array; auth_tag: Uint8Array }>(
        `SELECT k.encrypted_secret_key, k.salt, k.nonce, k.auth_tag FROM keys k
           JOIN did_documents d ON d.id = k.did_document_id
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
      createCommunity(trust.ds, { name: 'Bots', kind: 'vtn', adminIdentityIds: [identity.id], keyPassphrase: PASSPHRASE }),
      /only human VTAs/,
    );
  } finally {
    await trust.close();
  }
});
