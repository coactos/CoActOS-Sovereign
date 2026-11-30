/**
 * Embedded VTA layer: seed-derived keys, did:scid:vh creation, rotation-log
 * rows, context delegation, and interop with the upstream agent path.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SqliteDataSource } from '@p2p-trust-stack/core/db/sqlite-data-source.js';
import { RotationLogStore } from '@p2p-trust-stack/core/did/rotation-log-store.js';
import { IdentityResolver } from '@p2p-trust-stack/core/services/identity-resolver.js';
import { ScidVhMethod } from '@p2p-trust-stack/core/did/scid-vh-method.js';
import { createVta } from '@p2p-trust-stack/core/services/vta.js';
import { decryptSecretKey } from '@p2p-trust-stack/core/keystore/sqlite-keystore.js';
import { exportSeedPhrase, importSeedPhrase } from '@p2p-trust-stack/core/crypto/seed-phrase.js';
import { computeNextKeyCommitment } from '@p2p-trust-stack/core/did/rotation-codec.js';
import { verifyDtgProof } from '@p2p-trust-stack/core/services/dtg-credential.js';
import { extractEd25519PublicKey } from '@p2p-trust-stack/core/relationship/key-extract.js';
import { ed25519 } from '@noble/curves/ed25519.js';
import { rotationKeyPair, rotationSeed } from '../src/identity/seed-keys.ts';
import { createScidVhFromSeed } from '../src/identity/create-from-seed.ts';
import { appendRotationEntries, readRotationLog } from '../src/identity/rotation-log-rows.ts';
import { buildContextDelegation, verifyContextDelegation } from '../src/identity/delegation.ts';
import { EmbeddedVtaLayer, candidateSigningKeys, type SecretStore } from '../src/identity/vta-layer.ts';
import { runBundledTrustMigrations } from '../src/db/run-bundled-migrations.ts';
import { deriveContextSigningKey } from '../src/context/derive.ts';

const eq = (a: Uint8Array, b: Uint8Array) => Buffer.compare(Buffer.from(a), Buffer.from(b)) === 0;
const seedOf = (n: number) => Uint8Array.from({ length: 32 }, (_, i) => (i * 7 + n) & 0xff);
const memoryStore = (): SecretStore & { map: Map<string, string> } => {
  const map = new Map<string, string>();
  return { map, get: async (k) => map.get(k) ?? null, set: async (k, v) => void map.set(k, v), delete: async (k) => void map.delete(k) };
};
const resolverFor = (log: unknown[]) => new ScidVhMethod({ store: { getLog: () => log, getLatestEntry: () => log.at(-1) } as never });

// ── seed-derived keys ───────────────────────────────────────────────────────

test('index 0 is the root seed itself; other indices are distinct and deterministic', () => {
  const seed = seedOf(1);
  assert.ok(eq(rotationSeed(seed, 0), seed));
  assert.ok(eq(rotationSeed(seed, 3, 1), rotationSeed(seed, 3, 1)));
  const all = [rotationSeed(seed, 1), rotationSeed(seed, 2), rotationSeed(seed, 1, 1), rotationSeed(seedOf(2), 1)];
  assert.equal(new Set(all.map((u) => Buffer.from(u).toString('hex'))).size, all.length);
  assert.throws(() => rotationSeed(seed, 0, 1));
  assert.throws(() => rotationSeed(new Uint8Array(16), 1));
});

test('a seed-created VTA resolves with upstream ScidVhMethod and pre-commits index 1', () => {
  const seed = seedOf(3);
  const g = createScidVhFromSeed(seed, { createdAt: 1_790_000_000 });
  assert.ok(g.did.startsWith('did:scid:vh:1:'));
  const doc = resolverFor(g.log).resolve(g.did);
  assert.ok(eq(extractEd25519PublicKey(doc), rotationKeyPair(seed, 0).publicKey));
  assert.ok(eq(g.log[0].nextKeyCommitments[0], computeNextKeyCommitment(rotationKeyPair(seed, 1).publicKey)));
  assert.equal(createScidVhFromSeed(seed, { createdAt: 1_790_000_000 }).did, g.did, 'deterministic for a given seed + time');
});

test('upstream rotate() with seed-derived keys yields a log that resolves to index 1', async () => {
  const seed = seedOf(4);
  const g = createScidVhFromSeed(seed);
  const entry1 = await new ScidVhMethod().rotate({
    currentLog: g.log,
    outgoingSigningKeyPair: rotationKeyPair(seed, 0),
    newSigningKeyPair: rotationKeyPair(seed, 1),
    nextSigningPublicKey: rotationKeyPair(seed, 2).publicKey,
    witnessAttestations: [],
  });
  const log = [...g.log, entry1];
  assert.ok(eq(extractEd25519PublicKey(resolverFor(log).resolve(g.did)), rotationKeyPair(seed, 1).publicKey));
});

// ── rotation_log rows ───────────────────────────────────────────────────────

test('rotation_log rows are interchangeable with upstream RotationLogStore', async () => {
  const ds = new SqliteDataSource(':memory:');
  await runBundledTrustMigrations(ds);
  const raw = ds.getRawDb();
  const upstream = new RotationLogStore(raw, new IdentityResolver(raw));

  const mk = async (seed: Uint8Array) => {
    const g = createScidVhFromSeed(seed);
    const identityUuid = `u-${g.did}`;
    const docUuid = `d-${g.did}`;
    await ds.run("INSERT INTO identities (uuid, role, custody, created_at, updated_at) VALUES (?, 'vta', 'remote', 0, 0)", identityUuid);
    await ds.run(
      "INSERT INTO did_documents (uuid, identity_uuid, did, method, document_json, is_primary, status, created_at) VALUES (?, ?, ?, 'did:scid:vh', '{}', 1, 'active', 0)",
      docUuid, identityUuid, g.did,
    );
    return { g, docUuid, identityUuid };
  };

  const a = await mk(seedOf(5));
  await appendRotationEntries(ds, { didDocumentUuid: a.docUuid }, a.g.log);
  assert.deepEqual(upstream.getLog(a.g.did), a.g.log, 'upstream reads what we wrote');

  const b = await mk(seedOf(6));
  for (const e of b.g.log) upstream.appendEntry(b.g.did, e);
  assert.deepEqual(await readRotationLog(ds, b.docUuid), b.g.log, 'we read what upstream wrote');
  assert.equal(await appendRotationEntries(ds, { didDocumentUuid: b.docUuid }, b.g.log), 0, 'idempotent');
});

// ── delegation (VDC) ────────────────────────────────────────────────────────

test('context delegation verifies, and every tampering or mismatch is rejected', () => {
  const seed = seedOf(7);
  const g = createScidVhFromSeed(seed);
  const root = rotationKeyPair(seed, 0);
  const ctx = deriveContextSigningKey(root, 'coactos');
  const now = Math.floor(Date.now() / 1000);
  const vc = buildContextDelegation({
    vtaDid: g.did, rootSecretKey: root.secretKey, rootKeyVersion: 0, contextId: 'coactos',
    contextSigningPublicKey: ctx.publicKey, contextAgreementPublicKey: g.agreementKeyPair.publicKey,
    validUntil: now + 3600,
  });
  const ok = verifyContextDelegation(vc, { vtaDid: g.did, rootPublicKey: root.publicKey, contextId: 'coactos' });
  assert.ok(eq(ok.signingPublicKey, ctx.publicKey));
  assert.equal(ok.rootKeyVersion, 0);
  assert.ok(verifyDtgProof(vc, root.publicKey), 'plain upstream proof check agrees');

  const bad = (f: (v: typeof vc) => unknown) => JSON.parse(JSON.stringify(f(structuredClone(vc)) ?? null));
  const expect = { vtaDid: g.did, rootPublicKey: root.publicKey, contextId: 'coactos' };
  assert.throws(() => verifyContextDelegation(bad((v) => { (v.credentialSubject as any).delegate.signingKey = (v.credentialSubject as any).delegate.agreementKey.replace('z6LS', 'z6Mk'); return v; }), expect));
  assert.throws(() => verifyContextDelegation(bad((v) => { (v.credentialSubject as any).context = 'other'; return v; }), expect), /signature|context/);
  assert.throws(() => verifyContextDelegation(vc, { ...expect, rootPublicKey: rotationKeyPair(seed, 1).publicKey }), /signature/);
  assert.throws(() => verifyContextDelegation(vc, { ...expect, contextId: 'crowdfund' }), /context/);
  assert.throws(() => verifyContextDelegation(vc, { ...expect, vtaDid: 'did:scid:vh:1:someoneElse' }), /issued by/);
  assert.throws(() => verifyContextDelegation(vc, { ...expect, now: now + 7200 }), /expired/);
});

// ── embedded VTA layer ──────────────────────────────────────────────────────

async function layer() {
  const secrets = memoryStore();
  const ds = new SqliteDataSource(':memory:');
  return { ds, secrets, vta: await EmbeddedVtaLayer.open(ds, secrets) };
}

test('create → recovery phrase → context; the trust DB never holds a private key', async () => {
  const { ds, secrets, vta } = await layer();
  const created = await vta.createVta('Ada Lovelace');
  assert.equal(created.mnemonic.split(' ').length, 24);
  assert.equal(created.rootKeyVersion, 0);
  assert.equal((await vta.getVta())?.did, created.did);
  assert.equal(await vta.exportSeedPhrase(), created.mnemonic);
  await assert.rejects(vta.createVta('Again'), /already/);

  const secretCols = await ds.get<{ n: number }>('SELECT count(*) AS n FROM keys WHERE encrypted_secret_key IS NOT NULL');
  assert.equal(secretCols!.n, 0);
  assert.deepEqual([...secrets.map.keys()], ['vta.rootSeed']);

  const bundle = await vta.provisionContext('coactos');
  const verified = verifyContextDelegation(bundle.delegation, {
    vtaDid: created.did, rootPublicKey: extractEd25519PublicKey(created.document), contextId: 'coactos',
  });
  assert.ok(eq(verified.signingPublicKey, bundle.signingKeyPair.publicKey));
  assert.ok(eq(verified.agreementPublicKey, bundle.agreementKeyPair.publicKey));
  assert.deepEqual((await vta.provisionContext('coactos')).delegation, bundle.delegation, 'delegation reused');
  const other = await vta.provisionContext('crowdfund');
  assert.ok(!eq(other.signingKeyPair.publicKey, bundle.signingKeyPair.publicKey), 'contexts are isolated');
});

test('a second device restores the same VTA and derives the same context keys', async () => {
  const a = await layer();
  const created = await a.vta.createVta('Grace');
  const log = await a.vta.rotationLog();
  const ctxA = await a.vta.provisionContext('coactos');

  const b = await layer();
  const keys = await candidateSigningKeys(created.mnemonic, 3);
  assert.ok(eq(keys[0], extractEd25519PublicKey(created.document)), 'lookup key for restore');
  const restored = await b.vta.restoreFromSeedPhrase(created.mnemonic, created.did, log, 'Grace');
  assert.equal(restored.did, created.did);
  const ctxB = await b.vta.provisionContext('coactos');
  assert.ok(eq(ctxB.signingKeyPair.publicKey, ctxA.signingKeyPair.publicKey));
  assert.ok(eq(ctxB.agreementKeyPair.publicKey, ctxA.agreementKeyPair.publicKey));

  const c = await layer();
  const stranger = (await (await layer()).vta.createVta('Mallory')).mnemonic;
  await assert.rejects(c.vta.restoreFromSeedPhrase(stranger, created.did, log, 'Mallory'), /does not control/);
  await assert.rejects(c.vta.restoreFromSeedPhrase('not a real phrase', created.did, log, 'x'), /not valid/);
});

// ── interop with the upstream agent path (the stack's createVta) ───────────

test('interop: a VTA created by the agent path restores into CoActOS from its seed phrase', async () => {
  const agentDb = new SqliteDataSource(':memory:');
  await runBundledTrustMigrations(agentDb);
  const agent = await createVta(agentDb, { name: 'Agent User', subjectKind: 'human', passphrase: 'correct horse battery', method: 'scid-vh' } as never);
  const keyRow = await agentDb.get<{ public_key: Uint8Array; encrypted_secret_key: Uint8Array; salt: Uint8Array; nonce: Uint8Array; auth_tag: Uint8Array }>(
    "SELECT public_key, encrypted_secret_key, salt, nonce, auth_tag FROM keys WHERE identity_uuid = ? AND key_type = 'ed25519'", agent.identity.uuid,
  );
  const rootSecret = await decryptSecretKey({ ciphertext: keyRow!.encrypted_secret_key, salt: keyRow!.salt, nonce: keyRow!.nonce, authTag: keyRow!.auth_tag }, 'correct horse battery');
  const { mnemonic } = exportSeedPhrase({ secretKey: rootSecret, publicKey: new Uint8Array(keyRow!.public_key) });
  const raw = agentDb.getRawDb();
  const agentDid = agent.didDocument.did;
  assert.ok(agentDid.startsWith('did:scid:vh:1:'));
  const agentLog = new RotationLogStore(raw, new IdentityResolver(raw)).getLog(agentDid);
  assert.ok(agentLog.length > 0, 'agent stored its rotation log');

  const { vta } = await layer();
  const restored = await vta.restoreFromSeedPhrase(mnemonic, agentDid, agentLog, 'Agent User');
  assert.equal(restored.did, agentDid, 'same SCID');
  const bundle = await vta.provisionContext('coactos');
  verifyContextDelegation(bundle.delegation, { vtaDid: agentDid, rootPublicKey: new Uint8Array(keyRow!.public_key), contextId: 'coactos' });
});

test('interop: a VTA created in CoActOS is restorable by the agent path and its delegation verifies there', async () => {
  const { ds, vta } = await layer();
  const created = await vta.createVta('Coactos User');
  const bundle = await vta.provisionContext('coactos');

  // Agent side: import the phrase with upstream importSeedPhrase, resolve the log with upstream code.
  const root = await importSeedPhrase(created.mnemonic, async (seed) => ({ secretKey: seed, publicKey: ed25519.getPublicKey(seed) }));
  const raw = ds.getRawDb();
  const log = new RotationLogStore(raw, new IdentityResolver(raw)).getLog(created.did);
  const doc = resolverFor(log).resolve(created.did);
  assert.ok(eq(extractEd25519PublicKey(doc), root.publicKey), 'key continuity: phrase controls the resolved DID');
  assert.ok(verifyDtgProof(bundle.delegation, extractEd25519PublicKey(doc)), 'upstream verifies the CoActOS delegation');
});
