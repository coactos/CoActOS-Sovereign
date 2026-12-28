/**
 * CoActOS app-trust layer inside the embedded agent (S3 · Path A).
 *
 * This runs the SAME layer the phone app runs — `vta-core`'s `EmbeddedVtaLayer` —
 * so the iPad behaves identically to an Android device: the VTA keys and every
 * trust operation (app contexts, signature credentials, peer VRCs) live *here*, in
 * the agent, and the WebView drives them over the Capacitor bridge. The app talks
 * to it through `ShellAgentHost` (mobile/src/shell-host.ts), which satisfies the
 * same `AgentHost` contract `CoactosClient` uses on a phone.
 *
 * `vta.bundle.mjs` is compiled from `@coactos/vta-core` by `scripts/bundle-vta.mjs`
 * (the agent runs plain JS; vta-core is TypeScript). The SQLite store is the
 * vendored `node:sqlite` DataSource.
 *
 * Everything crossing the bridge is JSON; the only raw bytes are the context key
 * pairs, which are base64-encoded here.
 */
import { randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

const b64 = (u) => Buffer.from(u).toString('base64');

/** The context bundle carries raw key pairs; encode them for the JSON bridge. */
function encodeBundle(b) {
  return {
    contextId: b.contextId,
    vtaDid: b.vtaDid,
    signingKeyPair: { secretKey: b64(b.signingKeyPair.secretKey), publicKey: b64(b.signingKeyPair.publicKey) },
    agreementKeyPair: { secretKey: b64(b.agreementKeyPair.secretKey), publicKey: b64(b.agreementKeyPair.publicKey) },
    delegation: b.delegation,
  };
}

let vault = null;

/** The file with the root seed, next to the trust database. It is locked with the passphrase: see app-core's key-vault.ts. */
export async function keyVault(home) {
  const { KeyVault } = await import('./vta.bundle.mjs');
  const { hashRaw } = await import('@node-rs/argon2');
  // The same strength as the trust stack's own key store.
  return (vault ??= new KeyVault(join(home, 'coactos-secrets.json'), async (passphrase, salt) =>
    new Uint8Array(await hashRaw(passphrase, { salt: new Uint8Array(salt), outputLen: 32, algorithm: 2, memoryCost: 19456, timeCost: 2, parallelism: 1 }))));
}

/** Open (or create) the CoActOS VTA layer under `home`. What needs the root seed fails until the vault is open. */
export async function createVtaLayer(home) {
  const { EmbeddedVtaLayer, SqliteDataSource } = await import('./vta.bundle.mjs');
  mkdirSync(home, { recursive: true });
  const store = (await keyVault(home)).store();
  const dbPath = join(home, 'coactos-vta.db');
  // Recover any uncommitted WAL data (e.g. after an abrupt kill during an update)
  // before the VTA layer opens the DB, so the identity is never hidden. Use a raw
  // connection so the checkpoint runs even if the layer's own open path skips it.
  try {
    const { DatabaseSync } = await import('node:sqlite');
    const raw = new DatabaseSync(dbPath);
    raw.prepare('PRAGMA journal_mode = WAL').get();
    raw.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get();
    raw.close();
    console.log('[vta] WAL checkpointed on open');
  } catch (e) {
    console.error('[vta] WAL checkpoint failed:', e);
  }
  openDb = new SqliteDataSource(dbPath);
  return EmbeddedVtaLayer.open(openDb, store);
}

let openDb = null;

/** AI agents this person runs with their own AI tool, by DID: each worked out from the person's seed when it is first needed. */
const agents = new Map();

/** `known`: its DID and public log, as the organization keeps them. Without it, a new agent identity is made. */
async function agentLayer(layer, label, known) {
  const open = known && agents.get(`${label} ${known.did}`);
  if (open) return open;
  const { SqliteDataSource, decodeRotationLogEntry } = await import('./vta.bundle.mjs');
  const log = known?.log.map((e) => decodeRotationLogEntry(new Uint8Array(Buffer.from(String(e), 'base64'))));
  const agent = await layer.agentIdentity(new SqliteDataSource(':memory:'), label, known && { did: String(known.did), log });
  agents.set(`${label} ${(await agent.getVta()).did}`, agent);
  return agent;
}

/** Let go of the trust database's file, so that a restore can put another in its place. */
export async function closeVtaLayer() {
  const db = openDb;
  openDb = null;
  agents.clear();
  if (db) await db.close();
}

/** One bridge op per `AgentHost` method (mirrors mobile/src/shell-host.ts). */
export function registerVtaOps(channel, run, send, getLayer) {
  const von = (op, fn) => channel.on(op, (...args) => {
    const { id, ...p } = args[0] ?? {};
    run(op, async () => {
      try { send(op, { id, ok: true, result: await fn(await getLayer(), p) }); }
      catch (e) { send(op, { id, ok: false, error: String((e && e.message) || e) }); }
    });
  });

  // What the WebView locks chat with. Made once, kept beside the root seed, given only while the app is unlocked.
  let chatKey = null;
  von('vault.chatKey', () => (chatKey ??= (async () => {
    const store = (await keyVault()).store();
    let key = await store.get('chat.key');
    if (!key) await store.set('chat.key', key = randomBytes(32).toString('base64'));
    return key;
  })().finally(() => { chatKey = null; })));

  von('vta.get', (l) => l.getVta());
  von('vta.list', (l) => l.listCredentials());
  // The rotation log's entries carry Uint8Arrays, which JSON can't carry: encode
  // each to base64 (the app decodes them back in ShellAgentHost.rotationLog).
  von('vta.rotationLog', async (l) => {
    const { encodeRotationLogEntry } = await import('./vta.bundle.mjs');
    return (await l.rotationLog()).map((e) => Buffer.from(encodeRotationLogEntry(e)).toString('base64'));
  });
  // The 24 words behind this identity's seed — the same layer a phone runs, so the same
  // words a phone shows. Read on demand; the app asks for them on the recovery screen.
  von('vta.exportSeedPhrase', (l) => l.exportSeedPhrase());
  von('vta.provisionContext', (l, p) => l.provisionContext(String(p.contextId ?? '')).then(encodeBundle));
  von('vta.saveCredential', (l, p) => l.saveMembershipCredential(p.vc, p.status));
  von('vta.listCredentials', (l) => l.listCredentials());
  von('vta.signArtifact', (l, p) => l.signArtifact(String(p.contextId ?? ''), p.request));
  von('vta.attestArtifact', (l, p) => l.attestArtifact(p.request));
  // A device's own keys (a browser) are delegated by the VTA: base64 in, credential out.
  von('vta.delegateDevice', (l, p) => l.delegateDeviceKeys({
    contextId: String(p.contextId ?? ''),
    signingPublicKey: new Uint8Array(Buffer.from(String(p.signingPublicKey ?? ''), 'base64')),
    agreementPublicKey: new Uint8Array(Buffer.from(String(p.agreementPublicKey ?? ''), 'base64')),
    validUntil: Number(p.validUntil ?? 0),
    ...(Array.isArray(p.purposes) ? { purposes: p.purposes } : {}),
  }));
  von('agent.open', async (l, p) => {
    const { encodeRotationLogEntry } = await import('./vta.bundle.mjs');
    const agent = await agentLayer(l, String(p.label ?? ''), p.known);
    return { did: (await agent.getVta()).did, log: (await agent.rotationLog()).map((e) => b64(encodeRotationLogEntry(e))) };
  });
  const ofAgent = (l, p) => agentLayer(l, String(p.label ?? ''), p.known);
  von('agent.provisionContext', async (l, p) => (await ofAgent(l, p)).provisionContext(String(p.contextId ?? '')).then(encodeBundle));
  von('agent.saveCredential', async (l, p) => (await ofAgent(l, p)).saveMembershipCredential(p.vc, p.status));
  von('agent.signArtifact', async (l, p) => (await ofAgent(l, p)).signArtifact(String(p.contextId ?? ''), p.request));
  von('vta.keepSignature', (l, p) => l.keepSignature(p.vc, p.signerRotationLog));
  von('vta.listSignatures', (l, p) => l.listSignatures(p.artifactId));
  von('vta.signRelationshipMessage', (l, p) => l.signRelationshipMessage(p.message));
  von('vta.completeRelationship', (l, p) => l.completeRelationship(p.input));
  von('vta.keepPeerVrc', (l, p) => l.keepPeerVrc(p.vc, p.issuerRotationLog));
  von('vta.listRelationships', (l) => l.listRelationships());
  von('vta.removeRelationship', (l, p) => l.removeRelationship(String(p.peerDid ?? '')));
}
