// CoActOS device shell — the embedded Node app (composition root). S3.
//
// Mirrors TrustStackers/agent-app-mobile (www/nodejs/index.js): the WebView is the
// UI and the Capacitor `bridge` module replaces HTTP. The app programs against
// `@p2p-trust-stack/app-api` ONLY (its domains are TSP-over-libp2p — the trust fabric).
import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { createRequire } from 'node:module';

// The bridge module is CommonJS, provided by the Capacitor Node.js plugin
// (resolved through its runtime, not from node_modules).
const require = createRequire(import.meta.url);
const { channel, app } = require('bridge');
import { closeVtaLayer, createVtaLayer, keyVault, registerVtaOps } from './vta.js';
import { closeAppDb, openAppDb, registerAppOps } from './app.js';
import { registerBackupOps } from './backup.js';
import { passphraseKeys } from './passphrase-key.js';

// CRITICAL: set P2PTS_HOME to a writable path BEFORE importing the stack. The
// app-api has a module-level side effect (AgentRegistry -> ensureP2ptsHome mkdir)
// that crashes on the Android default `/data/.p2pts` (not writable). resolveP2ptsHome()
// checks this variable first.
process.env.P2PTS_HOME = `${app.datadir()}/p2pts`;

/** One device agent per device; CoActOS is one app context on the person's VTA. */
const AGENT_NAME = 'coactos';

/** Send an event to the WebView. */
const send = (event, data = {}) => channel.post(event, data);
const fail = (step, err) => send('error', { step, message: String((err && err.message) || err) });
const log = (...a) => { try { console.log('[coactos]', ...a); } catch { /* ignore */ } };

let stack = null;
let handle = null;
let started = false;
/** A salted hash of the passphrase the agent was opened with. */
let openedWith = null;

const passphraseHash = (passphrase, salt) => scryptSync(String(passphrase), salt, 32);

/** The agent can outlive the page: a page that starts again is locked again, and needs the right passphrase. */
function checkPassphrase(passphrase) {
  if (!openedWith || !timingSafeEqual(openedWith.hash, passphraseHash(passphrase, openedWith.salt))) throw new Error('Wrong passphrase.');
}

const vault = () => keyVault(process.env.P2PTS_HOME);
const nodeHost = async () => (await import('@p2p-trust-stack/app-api')).createNodeHost({ home: process.env.P2PTS_HOME });

/** Create (or unlock) the device agent and start it. Idempotent. */
async function openStack(passphrase, name) {
  if (stack) { checkPassphrase(passphrase); return stack; }
  const { createAgentStack } = await import('@p2p-trust-stack/app-api');
  const host = await nodeHost();
  // Adopt the agent handle so the shell can also read the VTA's rotation log
  // (needed to present the identity for instance setup/join, §1/§2).
  handle = host.agentExists(name)
    ? await host.unlockAgent({ name, passphrase })
    : await host.createAgent({ name, passphrase });
  stack = await createAgentStack({ host, adopt: handle });
  const salt = randomBytes(16);
  openedWith = { salt, hash: passphraseHash(passphrase, salt) };
  if (!started) { await stack.start(); started = true; }
  return stack;
}

async function closeStack() {
  const [s, h] = [stack, handle];
  stack = null; handle = null; started = false; openedWith = null;
  (await vault()).close();
  if (s) await s.stop();
  else if (h) await h.stop();
}

/**
 * Open this phone's identity. The CoActOS identity lives in the app-trust layer, the
 * same layer the phone app runs. A new one is made only when the person asked for that
 * (`create`): someone who already has an identity must be able to restore it instead.
 */
async function open(passphrase, name = AGENT_NAME, create = false) {
  const layer = await getVtaLayer();
  const known = await layer.getVta();
  if (!known && !create) throw new Error('There is no identity on this phone yet.');
  if (await layer.needsWords()) throw new Error('This phone needs your 24 words before it can be unlocked.');
  await openStack(passphrase, name);
  const v = await vault();
  if (!v.isOpen) {
    // Not open for good while the key is not: the next try starts over.
    try { await v.open(passphrase); } catch (e) { await closeStack(); throw e; }
  }
  if (!known) await layer.createVta(String(name || AGENT_NAME));
  return stack;
}

const withPassphrase = passphraseKeys(channel, send);

const run = (step, fn) => { void fn().catch((e) => fail(step, e)); };

// ---------------------------------------------------------------------------
// Operations (one event each; the WebView replies on `message`/`ready`).
// ---------------------------------------------------------------------------
channel.on('open', ({ id, name, passphrase, create } = {}) => run('open', async () => {
  try {
    await backup.ready();
    await withPassphrase(String(passphrase ?? ''), () => open(String(passphrase ?? ''), String(name ?? ''), create === true));
    const me = await (await getVtaLayer()).getVta();
    send('open', { id, ok: true, result: { did: me?.did ?? null, name: me?.name ?? null } });
  } catch (e) {
    send('open', { id, ok: false, error: String((e && e.message) || e) });
  }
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
// (legacy uncorrelated `relationshipsConnect` handler removed: it dual-fired with the
// correlated version below, so every scan called connect twice and the second
// insertOutbound threw "relationship already exists".)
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
// (legacy uncorrelated `credentialAcceptInvitation` handler removed: same dual-fire
// hazard as relationshipsConnect; the correlated version below is the one used.)

// One op per line: `on('wireName', (stack, payload) => stackDomain.method(…))`.
// The UI sends `wireName`; the agent replies `wireName` with the domain result.
// Mirrors device-agent/src/bridge.ts HANDLERS (dot-names there, camelCase here).
const on = (op, fn) => channel.on(op, (...args) => {
  const { id, ...payload } = args[0] ?? {};
  run(op, async () => {
    try { send(op, { id, ok: true, result: await fn(stack, payload) }); }
    catch (e) { send(op, { id, ok: false, error: String((e && e.message) || e) }); }
  });
});

// Correlated (request/response) wrappers for the trust queries the app drives over `request()`.
// `oobi`, `relationshipsList`/`Connect`/`Get`, `communitiesList` and the credential-invitation
// ops exist above only as the legacy uncorrelated `channel.on` handlers, whose replies carry no
// `id` and are therefore dropped by the WebView — so re-register them in the correlated envelope.
on('oobi', (s) => s.relationships.oobi());
// The QR needs the *unsigned* introduction: the signed OOBI embeds an ML-DSA-65 signature
// (several KB) that no single QR code can carry. Decode and re-encode without it — peers
// accept the 4-item form, which is the same identity, just not yet signature-bound.
on('oobiShort', async (s) => {
  const { oobi } = await s.relationships.oobi();
  const { decodeOobi, encodeOobi } = await import('@p2p-trust-stack/core/relationship/oobi.js');
  const { mlDsa65Signature: _dropped, ...intro } = decodeOobi(oobi);
  return { oobi: encodeOobi(intro) };
});
on('relationshipsList', (s) => s.relationships.list());
on('relationshipsGet', (s, p) => s.relationships.get(String(p.peerDid ?? '')));
on('relationshipsConnect', async (s, p) => {
  try {
    return await s.relationships.connect(String(p.oobi ?? ''));
  } catch (e) {
    const msg = String((e && e.message) || e);
    // The in-person ceremony is mutual (or a scan is retried): connecting to a peer you
    // already have a relationship with (inbound, outbound or established) is a no-op, not
    // an error. The stack throws `relationship already exists` for this case.
    if (/already exists|already connected|relationship exists/i.test(msg) || (e && e.code === 'relationship_exists')) {
      return { ok: true, message: 'Already connected' };
    }
    throw e;
  }
});
on('communitiesList', (s) => s.communities.list());
on('credentialInvitations', (s) => s.credentials.invitations());
on('credentialAcceptInvitation', (s, p) => s.credentials.acceptInvitation(String(p.uuid ?? '')));

on('identityCurrent', (s) => s.identity.current());
on('identitySign', (s, p) => s.identity.sign(String(p.message ?? '')));
on('identityList', (s) => s.identity.list());
on('identityCreate', (s, p) => s.identity.create({ name: String(p.name ?? ''), passphrase: String(p.passphrase ?? ''), subjectKind: p.subjectKind }));
on('identityImport', (s, p) => s.identity.import({ name: String(p.name ?? ''), mnemonic: String(p.mnemonic ?? ''), passphrase: String(p.passphrase ?? '') }));
on('identityActivate', (s, p) => s.identity.activate({ name: String(p.name ?? ''), passphrase: String(p.passphrase ?? '') }));
on('identityDeactivate', (s) => s.identity.deactivate());
on('identityRecoveryState', (s) => s.identity.recoveryState());
on('identityLookup', (s, p) => s.identity.lookup(String(p.did ?? '')));
// The VTA's rotation log (did:scid:vh) in wire form — proves key control to an
// instance during org setup (§1) and invite join (§2) when there is no delegation.
on('identityRotationLog', async () => {
  if (!handle) throw new Error('No identity is open on this device.');
  const { encodeRotationLogEntry } = await import('@p2p-trust-stack/core/did/rotation-codec.js');
  return {
    did: handle.getDid(),
    rotationLog: handle.listRotationLog().map((e) => Buffer.from(encodeRotationLogEntry(e)).toString('base64')),
  };
});

on('connectivityHealth', (s) => s.connectivity.health());
on('connectivityReady', (s) => s.connectivity.ready());
on('connectivityStatus', (s) => s.connectivity.status());
on('connectivityRefresh', (s) => s.connectivity.refresh());
on('connectivityConnectUtility', (s, p) => s.connectivity.connectUtility(String(p.oobi ?? '')));
on('connectivityUtilityStatus', (s) => s.connectivity.utilityStatus());
on('connectivityVtns', (s) => s.connectivity.vtns());
on('connectivityConnectVtn', (s, p) => s.connectivity.connectVtn(String(p.vtnKey ?? '')));
on('connectivityPushIdentity', (s) => s.connectivity.pushIdentity());
on('connectivityNetworkProfile', (s) => s.connectivity.networkProfile());
on('connectivityExplainFailure', (s, p) => s.connectivity.explainFailure(String(p.operation ?? ''), p.kind));

on('relationshipsConnectDiscovered', (s, p) => s.relationships.connectDiscovered(p));
on('relationshipsReconnect', (s, p) => s.relationships.reconnect(String(p.peerDid ?? '')));
on('relationshipsDuplicateNotice', (s, p) => s.relationships.duplicateNotice(String(p.peerDid ?? '')));
on('relationshipsDisconnect', (s, p) => s.relationships.disconnect(String(p.peerDid ?? '')));
on('relationshipsAcknowledge', (s, p) => s.relationships.acknowledge(String(p.peerDid ?? '')));
on('relationshipsCeremonyStatus', (s, p) => s.relationships.ceremonyStatus(String(p.peerDid ?? '')));
on('relationshipsResetCeremony', (s, p) => s.relationships.resetCeremony(String(p.peerDid ?? '')));
on('relationshipsDebug', (s, p) => s.relationships.debug(String(p.peerDid ?? '')));

on('messagingSend', (s, p) => s.messaging.send(String(p.peerDid ?? ''), String(p.body ?? ''), p.opts));
on('messagingTranscript', (s, p) => s.messaging.transcript(String(p.peerDid ?? ''), p.opts));
on('messagingLatest', (s, p) => s.messaging.latest(String(p.peerDid ?? '')));
on('messagingUnread', (s, p) => s.messaging.unread(p.opts));
on('messagingClear', (s, p) => s.messaging.clear(String(p.peerDid ?? '')));

on('namesRegister', (s, p) => s.names.register({ name: String(p.name ?? ''), namespace: String(p.namespace ?? ''), profileUuid: p.profileUuid }));
on('namesResolve', (s, p) => s.names.resolve(String(p.nameUri ?? '')));
on('namesRevoke', (s, p) => s.names.revoke({ name: String(p.name ?? ''), namespace: String(p.namespace ?? '') }));
on('namesList', (s) => s.names.list());

on('profilesList', (s) => s.profiles.list());
on('profilesCreate', (s, p) => s.profiles.create(p));
on('profilesUpdate', (s, p) => s.profiles.update(String(p.uuid ?? ''), p));
on('profilesRemove', (s, p) => s.profiles.remove(String(p.uuid ?? '')));
on('profilesClaims', (s, p) => s.profiles.claims(String(p.profileUuid ?? '')));
on('profilesAddClaim', (s, p) => s.profiles.addClaim(p));
on('profilesUpdateClaim', (s, p) => s.profiles.updateClaim(String(p.claimUuid ?? ''), p));
on('profilesRemoveClaim', (s, p) => s.profiles.removeClaim(String(p.claimUuid ?? '')));
on('profilesCard', (s, p) => s.profiles.card(String(p.profileUuid ?? ''), p.requestedKeys));
on('profilesSyncStatus', (s) => s.profiles.syncStatus());

on('credentialsIssue', (s, p) => s.credentials.issue(p));
on('credentialsVerify', (s, p) => s.credentials.verify(p));
on('credentialsDeclineInvitation', (s, p) => s.credentials.declineInvitation(String(p.uuid ?? '')));
on('credentialsViewModels', (s, p) => s.credentials.viewModels(p.filters));

on('communitiesGovernanceDocs', (s) => s.communities.governanceDocs());
on('communitiesDetail', (s, p) => s.communities.detail(String(p.did ?? '')));
on('communitiesCheckName', (s, p) => s.communities.checkName(String(p.name ?? '')));
on('communitiesParents', (s) => s.communities.parents());
on('communitiesAdminCandidates', (s) => s.communities.adminCandidates());
on('communitiesInvite', (s, p) => s.communities.invite(String(p.did ?? ''), { subjectDid: p.subjectDid, subjectName: p.subjectName, subjectIdentityUuid: p.subjectIdentityUuid, taskContext: p.taskContext }));
on('communitiesCreate', (s, p) => s.communities.create(p));
on('communitiesGovernanceProposals', (s) => s.communities.governanceProposals());
on('communitiesPropose', (s, p) => s.communities.propose(p));
on('communitiesApprove', (s, p) => s.communities.approve(String(p.proposalId ?? '')));
on('communitiesCeremonyLog', (s) => s.communities.ceremonyLog());
on('communitiesCeremonyLogThread', (s, p) => s.communities.ceremonyLogThread(String(p.threadId ?? '')));
on('communitiesPendingCeremonies', (s) => s.communities.pendingCeremonies());
on('communitiesApproveCeremony', (s, p) => s.communities.approveCeremony(String(p.ceremonyId ?? '')));
on('communitiesCeremony', (s, p) => s.communities.ceremony(String(p.ceremonyId ?? '')));
on('communitiesResetCeremony', (s, p) => s.communities.resetCeremony(String(p.ceremonyId ?? '')));

on('contextsProvision', (s, p) => s.contexts.provision(String(p.contextId ?? ''), p.options));
on('contextsList', (s) => s.contexts.list());
on('contextsRevoke', (s, p) => s.contexts.revoke(String(p.contextId ?? '')));
on('contextsGet', (s, p) => s.contexts.get(String(p.contextId ?? '')));
on('contextsIsExpired', (s, p) => s.contexts.isExpired(String(p.contextId ?? '')));

on('delegationsList', (s) => s.delegations.list());
on('delegationsCreate', (s, p) => s.delegations.create(p));
on('delegationsRevoke', (s, p) => s.delegations.revoke(String(p.uuid ?? '')));

// ── CoActOS app-trust layer (Path A / S3) ───────────────────────────────────
// The same layer the phone app runs (`vta-core`'s EmbeddedVtaLayer), inside the
// agent. The WebView drives it as an `AgentHost` over the bridge (mobile/src/
// shell-host.ts), so the app behaves identically to an Android device.
// A restore that was cut short is undone before anything is opened.
const backup = registerBackupOps(channel, run, send, {
  home: process.env.P2PTS_HOME,
  checkPassphrase,
  stack: {
    exists: async (name) => (await nodeHost()).agentExists(name),
    open: async (name, passphrase) => (await openStack(passphrase, name)).profiles,
    close: closeStack,
    remove: async (name) => (await nodeHost()).deleteAgent(name),
  },
  sealSecrets: async (passphrase, secrets) => (await vault()).seal(passphrase, secrets),
  profiles: () => { if (!stack) throw new Error('Unlock the app first.'); return stack.profiles; },
  layer: () => openLayer(),
  store: () => openAppDb(process.env.P2PTS_HOME),
  closeStores: async () => { await vtaLayer?.catch(() => {}); vtaLayer = null; await closeVtaLayer(); await closeAppDb(); },
});
let vtaLayer = null;
const openLayer = () => (vtaLayer ??= createVtaLayer(process.env.P2PTS_HOME));
const getVtaLayer = async () => { await backup.ready(); return openLayer(); };
registerVtaOps(channel, run, send, getVtaLayer);

// ── CoActOS app data layer (P3a) ────────────────────────────────────────────
// The device's PersonalSpace (and, later, its group-Space replicas) live in a
// SQLite app DB, separate from the stack trust DB (`@coactos/app-core`), and
// reference the stack by UUID/DID only. See docs/plan.md §6.
const getAppStore = async () => { await backup.ready(); return openAppDb(process.env.P2PTS_HOME); };
// The attesting op needs the VTA layer too (a self-issued VSC is signed there).
registerAppOps(channel, run, send, getAppStore, getVtaLayer);

// Boot.
log('ready · node', process.version, '· P2PTS_HOME', process.env.P2PTS_HOME);
send('ready', { node: process.version });
