// CoActOS device shell — the embedded Node app (composition root). S3.
//
// Mirrors TrustStackers/agent-app-mobile (www/nodejs/index.js): the WebView is the
// UI and the Capacitor `bridge` module replaces HTTP. The app programs against
// `@p2p-trust-stack/app-api` ONLY (its domains are TSP-over-libp2p — the trust fabric).
import { createRequire } from 'node:module';

// The bridge module is CommonJS, provided by the Capacitor Node.js plugin
// (resolved through its runtime, not from node_modules).
const require = createRequire(import.meta.url);
const { channel, app } = require('bridge');

// CRITICAL: set P2PTS_HOME to a writable path BEFORE importing the stack. The
// app-api has a module-level side effect (AgentRegistry -> ensureP2ptsHome mkdir)
// that crashes on the Android default `/data/.p2pts` (not writable). resolveP2ptsHome()
// checks this variable first.
process.env.P2PTS_HOME = `${app.datadir()}/p2pts`;

/** One device agent per device; CoActOS is one app context on the person's VTA. */
const AGENT_NAME = 'coactos';

/** Send an event to the WebView. */
const send = (event, data = {}) => channel.postMessage({ event, ...data });
const fail = (step, err) => send('error', { step, message: String((err && err.message) || err) });
const log = (...a) => { try { console.log('[coactos]', ...a); } catch { /* ignore */ } };

let stack = null;
let started = false;

/** Create (or unlock) the device agent and start it. Idempotent. */
async function open(passphrase) {
  if (stack) return stack;
  const { createAgentStack, createNodeHost } = await import('@p2p-trust-stack/app-api');
  const host = createNodeHost({ home: process.env.P2PTS_HOME });
  stack = await createAgentStack({ host, agent: { name: AGENT_NAME, passphrase } });
  if (!started) { await stack.start(); started = true; }
  return stack;
}

const run = (step, fn) => { void fn().catch((e) => fail(step, e)); };

// ---------------------------------------------------------------------------
// Operations (one event each; the WebView replies on `message`/`ready`).
// ---------------------------------------------------------------------------
channel.on('open', ({ passphrase } = {}) => run('open', async () => {
  await open(String(passphrase ?? ''));
  const me = await stack.identity.current();
  send('opened', { did: me?.did ?? null });
}));

channel.on('getInfo', () => run('info', async () => {
  const me = await stack.identity.current();
  const oobi = await stack.relationships.oobi();
  send('info', { did: me?.did ?? null, oobi: oobi?.oobi ?? null });
}));

// In-person connection: show this device's OOBI (the peer scans it and connects over TSP).
channel.on('oobi', () => run('oobi', async () => {
  const o = await stack.relationships.oobi();
  send('oobi', { oobi: o.oobi });
}));

// Trust queries (TSP-backed domains). Empty arrays are normal for a fresh agent.
channel.on('credentialsList', () => run('credentials', async () => {
  send('credentials', { credentials: await stack.credentials.list() });
}));
channel.on('relationshipsList', () => run('relationships', async () => {
  send('relationships', { relationships: await stack.relationships.list() });
}));
channel.on('communitiesList', () => run('communities', async () => {
  send('communities', { communities: await stack.communities.list() });
}));

// ── In-person connection + peer VRC (trust-flow §5) ─────────────────────────
// These mirror device-agent/src/bridge.ts HANDLERS with camelCase wire names.
channel.on('relationshipsConnect', ({ oobi } = {}) => run('relationshipsConnect', async () => {
  send('relationshipsConnected', await stack.relationships.connect(String(oobi ?? '')));
}));
channel.on('relationshipsGet', ({ peerDid } = {}) => run('relationshipsGet', async () => {
  send('relationshipsGet', { relationship: await stack.relationships.get(String(peerDid ?? '')) });
}));
channel.on('relationshipsVerify', ({ peerDid } = {}) => run('relationshipsVerify', async () => {
  send('relationshipsVerified', await stack.relationships.verify(String(peerDid ?? '')));
}));
channel.on('relationshipsVrc', ({ peerDid } = {}) => run('relationshipsVrc', async () => {
  send('relationshipsVrc', await stack.relationships.vrc(String(peerDid ?? '')));
}));
channel.on('relationshipsDtgVrc', ({ peerDid } = {}) => run('relationshipsDtgVrc', async () => {
  send('relationshipsDtgVrc', await stack.relationships.dtgVrc(String(peerDid ?? '')));
}));
channel.on('relationshipsGraph', () => run('relationshipsGraph', async () => {
  send('relationshipsGraph', { graph: await stack.relationships.graph() });
}));

// ── Membership credentials + invitations (trust-flow §7) ───────────────────
channel.on('credentialsSignatures', ({ uuid } = {}) => run('credentialsSignatures', async () => {
  send('credentialsSignatures', { signatures: await stack.credentials.signatures(String(uuid ?? '')) });
}));
channel.on('credentialRevoke', ({ uuid } = {}) => run('credentialRevoke', async () => {
  send('credentialRevoked', { credential: await stack.credentials.revoke(String(uuid ?? '')) });
}));
channel.on('credentialInvitations', () => run('credentialInvitations', async () => {
  send('credentialInvitations', { invitations: await stack.credentials.invitations() });
}));
channel.on('credentialAcceptInvitation', ({ uuid } = {}) => run('credentialAcceptInvitation', async () => {
  send('credentialAcceptInvitation', await stack.credentials.acceptInvitation(String(uuid ?? '')));
}));

// Boot.
log('ready · node', process.version, '· P2PTS_HOME', process.env.P2PTS_HOME);
send('ready', { node: process.version });
