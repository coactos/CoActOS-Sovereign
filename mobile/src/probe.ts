/**
 * Phase 1 device probe: exercises the portable P2P Trust Stack subset and the
 * device trust DB on a real React Native runtime. Each check reports PASS/FAIL.
 */
import * as SQLite from 'expo-sqlite';
import {
  primitives,
  cesrEncode,
  cesrDecode,
  CESR_CODES,
  createDidPeer4,
  resolveDidPeer4,
  ScidVhMethod,
  tspSeal,
  tspOpen,
  buildDtgCredential,
  verifyDtgProof,
  exportSeedPhrase,
  importSeedPhrase,
  deriveContextSigningKey,
  runBundledTrustMigrations,
  identitiesRepo,
  TRUST_SCHEMA_VERSION,
} from '@coactos/vta-core';
import { ExpoSqliteDataSource } from '@coactos/vta-core/expo';
import { EmbeddedVtaLayer, candidateSigningKeys, generateUuid } from '@coactos/vta-core';
import { CoactosClient, InstanceClient, decodeLog } from '@coactos/client-core';
import { installedPolyfills } from './polyfills';
import { secureStore } from './device';

export interface CheckResult {
  name: string;
  ok: boolean;
  ms: number;
  detail: string;
}

const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
const eq = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((v, i) => v === b[i]);

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}

/** Computed in Node by vta-core's derivation (itself checked against upstream's algorithm). */
const COACTOS_CONTEXT_VECTOR = 'e514e46a4859d98d0d9be9c20dc94d3aadf71cdf6da8ac76e7a82d5ed1a20576';

const checks: Array<[string, () => Promise<string>]> = [
  ['runtime polyfills', async () => {
    const native = Object.entries(installedPolyfills).filter(([, v]) => !v).map(([k]) => k);
    const shimmed = Object.entries(installedPolyfills).filter(([, v]) => v).map(([k]) => k);
    return `shimmed: ${shimmed.join(', ') || 'none'}; native: ${native.join(', ') || 'none'}`;
  }],

  ['Ed25519 sign/verify', async () => {
    const kp = primitives.generateEd25519KeyPair();
    const msg = new TextEncoder().encode('I consent');
    const sig = primitives.signEd25519(msg, kp.secretKey);
    assert(primitives.verifyEd25519(sig, msg, kp.publicKey), 'valid signature rejected');
    assert(!primitives.verifyEd25519(sig, new TextEncoder().encode('I object'), kp.publicKey), 'forged message accepted');
    return `64-byte signature, forgery rejected`;
  }],

  ['CESR encode/decode', async () => {
    const kp = primitives.generateEd25519KeyPair();
    const vid = cesrEncode(CESR_CODES.ED25519_PUBLIC_KEY, kp.publicKey);
    const decoded = cesrDecode(vid);
    assert(eq(decoded.bytes, kp.publicKey), 'round trip mismatch');
    return `VID ${vid.slice(0, 12)}…`;
  }],

  ['did:peer:4 create/resolve', async () => {
    const r = await createDidPeer4();
    const doc = resolveDidPeer4(r.did);
    assert(doc.id === r.did, 'resolved id mismatch');
    return `${r.did.slice(0, 24)}…`;
  }],

  ['did:scid:vh create/resolve (pre-rotation)', async () => {
    const creator = new ScidVhMethod();
    const created = await creator.create();
    const logs = new Map([[created.did, created.log]]);
    const memStore = {
      getLog: (did: string) => logs.get(did) ?? [],
      getLatestEntry: (did: string) => logs.get(did)?.at(-1),
    };
    const resolver = new ScidVhMethod({ store: memStore as never });
    const doc = resolver.resolve(created.did);
    assert(created.did.startsWith('did:scid:vh:1:'), `unexpected DID ${created.did}`);
    assert(doc.id === created.did, 'resolved id mismatch');
    assert(created.nextSigningKeyPairs.length > 0, 'no pre-rotated next keys');
    return `${created.did.slice(0, 26)}…, ${created.nextSigningKeyPairs.length} next key(s) committed`;
  }],

  ['TSP_GEN seal/open (signed)', async () => {
    const a = primitives.generateEd25519KeyPair();
    const b = primitives.generateEd25519KeyPair();
    const vidA = cesrEncode(CESR_CODES.ED25519_PUBLIC_KEY, a.publicKey);
    const vidB = cesrEncode(CESR_CODES.ED25519_PUBLIC_KEY, b.publicKey);
    const body = new TextEncoder().encode('proposal v3');
    const sealed = tspSeal({ vidSender: vidA, vidReceiver: vidB, payload: { type: 'TSP_GEN', body }, signingSecretKey: a.secretKey });
    const env = tspOpen({ message: sealed, senderPublicKey: a.publicKey });
    assert(env.payload.type === 'TSP_GEN' && eq((env.payload as { body: Uint8Array }).body, body), 'payload mismatch');
    let rejected = false;
    try { tspOpen({ message: sealed, senderPublicKey: b.publicKey }); } catch { rejected = true; }
    assert(rejected, 'wrong sender key accepted');
    return `${sealed.length} bytes, wrong-sender rejected`;
  }],

  ['HPKE auth seal/open (X25519 + ChaCha20-Poly1305)', async () => {
    const recipient = await primitives.generateHpkeKeyPair();
    const sender = await primitives.generateHpkeKeyPair();
    const aad = new TextEncoder().encode('coactos/chat');
    const sealed = await primitives.hpkeAuthSeal(recipient.publicKey, sender, new TextEncoder().encode('sender key'), aad);
    const opened = await primitives.hpkeAuthOpen(recipient, sender.publicKey, sealed.enc, sealed.ciphertext, aad);
    assert(new TextDecoder().decode(opened) === 'sender key', 'decrypted text mismatch');
    return `enc ${sealed.enc.length}B, ciphertext ${sealed.ciphertext.length}B`;
  }],

  ['DTG credential (VSC shape) build/verify', async () => {
    const kp = primitives.generateEd25519KeyPair();
    const vc = buildDtgCredential({
      subtype: 'SignatureCredential',
      id: `urn:uuid:${globalThis.crypto.randomUUID()}`,
      issuerDid: 'did:scid:vh:1:probeSigner',
      subjectDid: 'urn:coactos:probe:agreement:1:v1',
      claim: { signedDigest: 'sha256:00', artifactType: 'agreement', intent: 'assent' },
      validFrom: Math.floor(Date.now() / 1000),
      verificationMethod: 'did:scid:vh:1:probeSigner#key-1',
      signerSecretKey: kp.secretKey,
    });
    assert(verifyDtgProof(vc, kp.publicKey), 'valid proof rejected');
    const tampered = { ...vc, credentialSubject: { ...vc.credentialSubject, intent: 'reject' } };
    assert(!verifyDtgProof(tampered, kp.publicKey), 'tampered credential accepted');
    return `${vc.type.join('/')}, tamper rejected`;
  }],

  ['seed phrase export/import (node:crypto shim)', async () => {
    const kp = primitives.generateEd25519KeyPair();
    const { mnemonic } = exportSeedPhrase(kp);
    const restored = await importSeedPhrase(mnemonic, async (seed) => ({
      secretKey: seed,
      publicKey: (await import('@noble/curves/ed25519.js')).ed25519.getPublicKey(seed),
    }));
    assert(eq(restored.publicKey, kp.publicKey), 'restored key differs');
    return `${mnemonic.split(' ').length} words, key restored`;
  }],

  ['context key derivation matches reference', async () => {
    const root = { secretKey: Uint8Array.from({ length: 32 }, (_, i) => i + 1), publicKey: new Uint8Array(32) };
    const got = hex(deriveContextSigningKey(root, 'coactos').publicKey);
    assert(got === COACTOS_CONTEXT_VECTOR, `got ${got}`);
    return `coactos → ${got.slice(0, 16)}…`;
  }],

  ['device trust DB (expo-sqlite): migrations + repositories', async () => {
    const name = `probe-trust-${Date.now()}.db`;
    const ds = await ExpoSqliteDataSource.open(SQLite.openDatabaseAsync, name);
    try {
      const applied = await runBundledTrustMigrations(ds);
      assert(applied.length === TRUST_SCHEMA_VERSION, `applied ${applied.length} migrations`);
      assert((await runBundledTrustMigrations(ds)).length === 0, 'second run not a no-op');

      const id = await identitiesRepo.create(ds, { role: 'vta', custody: 'local', name: 'alice', realDid: 'did:scid:vh:1:probe' } as never);
      const row = await identitiesRepo.findByUuid(ds, id);
      assert(row?.name === 'alice', 'identity round trip failed');

      let rolledBack = false;
      try {
        await ds.transaction(async (tx) => {
          await tx.run("UPDATE identities SET name = 'mallory' WHERE id = ?", id);
          throw new Error('abort');
        });
      } catch { rolledBack = true; }
      assert(rolledBack && (await identitiesRepo.findByUuid(ds, id))?.name === 'alice', 'transaction did not roll back');

      const tables = await ds.all<{ n: number }>("SELECT count(*) AS n FROM sqlite_master WHERE type = 'table'");
      return `${applied.length} migrations, ${tables[0].n} tables, rollback OK`;
    } finally {
      await ds.close();
      await SQLite.deleteDatabaseAsync(name);
    }
  }],
];

/**
 * Live identity flow against a running instance, when a setup link is baked in
 * at bundle time (EXPO_PUBLIC_PROBE_SETUP_LINK). Uses its own trust DBs and
 * Keychain prefix so it never touches the person's real identity.
 */
const LIVE_SETUP_LINK = process.env.EXPO_PUBLIC_PROBE_SETUP_LINK;

checks.push(['secure storage (Keychain) round trip', async () => {
  const store = secureStore(`probe${Date.now()}.`);
  await store.set('vta.rootSeed', 'dGVzdA==');
  const got = await store.get('vta.rootSeed');
  await store.delete('vta.rootSeed');
  assert(got === 'dGVzdA==', `read back ${got}`);
  assert((await store.get('vta.rootSeed')) === null, 'delete did not remove the item');
  return 'write, read, delete OK';
}]);

// The full embedded VTA layer on device storage: create (binds Buffer blobs; see
// ExpoSqliteDataSource.toBind) and provision the CoActOS context. No network.
checks.push(['VTA layer: create identity + provision context (offline)', async () => {
  const tag = `probevta${Date.now()}`;
  const layer = await EmbeddedVtaLayer.open(
    await ExpoSqliteDataSource.open(SQLite.openDatabaseAsync, `${tag}.db`), secureStore(`${tag}.`),
  );
  try {
    const created = await layer.createVta('Iso');
    const ctx = await layer.provisionContext('coactos');
    return `${created.did.slice(0, 22)}…, ${created.mnemonic.split(' ').length} words, delegation ${ctx.delegation.type.at(-1)}`;
  } finally {
    await SQLite.deleteDatabaseAsync(`${tag}.db`).catch(() => {});
    await secureStore(`${tag}.`).delete('vta.rootSeed');
  }
}]);

if (LIVE_SETUP_LINK) {
  checks.push(['LIVE: create VTA → set up org → sign in → invite → restore on a 2nd layer', async () => {
    const tag = `probe${Date.now()}`;
    const open = async (n: number) => EmbeddedVtaLayer.open(
      await ExpoSqliteDataSource.open(SQLite.openDatabaseAsync, `${tag}-${n}.db`), secureStore(`${tag}.${n}.`),
    );
    const phone1 = await open(1);
    const created = await phone1.createVta('Probe Admin');
    const c1 = new CoactosClient(phone1);
    const joined = await c1.useLink(LIVE_SETUP_LINK, 'Probe Admin');
    const api = c1.client(joined.instance);
    const me = await api.me(await c1.accessToken(joined.instance));
    assert(me.isOrgAdmin && me.did === created.did, 'not signed in as the founding admin');
    const invite = await api.createInvite(await c1.accessToken(joined.instance), { maxUses: 3 });
    console.log(`PROBE_INVITE ${invite.joinUrl}`);

    // Restore the same VTA on a second, empty layer using only the phrase + the instance.
    const pub = new InstanceClient(joined.instance);
    const [k0] = await candidateSigningKeys(created.mnemonic, 1);
    const { did } = await pub.lookupByKey(Buffer.from(k0).toString('base64'));
    const phone2 = await open(2);
    await phone2.restoreFromSeedPhrase(created.mnemonic, did, decodeLog((await pub.didLog(did)).rotationLog), 'Probe Admin');
    const c2 = new CoactosClient(phone2);
    const me2 = await c2.client(joined.instance).me(await c2.accessToken(joined.instance));
    assert(me2.did === created.did, 'restored device signed in as someone else');
    for (const n of [1, 2]) {
      await SQLite.deleteDatabaseAsync(`${tag}-${n}.db`).catch(() => {});
      await secureStore(`${tag}.${n}.`).delete('vta.rootSeed');
    }
    return `org "${joined.orgName}", admin ${me.displayName}, invite …${invite.joinUrl.slice(-8)}, restore OK`;
  }]);
}

export async function runProbe(): Promise<CheckResult[]> {
  const results: CheckResult[] = [];
  for (const [name, fn] of checks) {
    const t0 = Date.now();
    const limitMs = name.startsWith('LIVE') ? 60_000 : 15_000;
    try {
      const detail = await Promise.race([
        fn(),
        new Promise<string>((_, reject) => setTimeout(() => reject(new Error(`timed out after ${limitMs / 1000}s`)), limitMs)),
      ]);
      results.push({ name, ok: true, ms: Date.now() - t0, detail });
      results[results.length - 1].ms = Date.now() - t0;
    } catch (err) {
      results.push({ name, ok: false, ms: Date.now() - t0, detail: (err as Error).message ?? String(err) });
    }
  }
  console.log(`PROBE_RESULT ${JSON.stringify(results)}`);
  return results;
}
