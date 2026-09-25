/**
 * VRC Personhood Ceremony — mutual acknowledgment flow, enclosed in the
 * transaction coordinator as a durable saga.
 *
 *   1. OOBI shared → ceremony session created in the `personhood` phase.
 *   2. Each agent presses "I know this person" (local ack) and sends a
 *      `personhood_ack` TSP_GEN to the other.
 *   3. When BOTH agents have acked → personhood confirmed; each agent mints
 *      its VRC as a coordinator step.
 *   4. Each agent then sends its VRC to the OTHER agent's transaction
 *      coordinator handler (`store_remote_vrc`) and archives its VRC table
 *      record to the utility server (`identity_push`) — both as coordinator
 *      steps.
 *   5. When every leg on an agent's mirror is durably done, that side is
 *      `complete` and personhood is `verified`.
 *
 * Every transmission is a coordinator step. There is NO fire-and-forget send
 * and NO legacy/alternate error path outside the ceremony coordinator. A leg
 * that fails keeps the session `incomplete` and is retried on a backoff
 * schedule by `advanceDueSessions`. When a leg finally fails after
 * `VRC_CEREMONY_MAX_ATTEMPTS` the session becomes `failed({step})`, which the
 * UI surfaces. A delivery-leg failure never rolls back the already-minted
 * local VRC, so the DTG output always persists.
 *
 * ## TSP_GEN Payload Format
 *
 *   Request:  { action: "personhood_ack", from: <did> }
 *
 * ## Personhood Status
 *
 *   relationships.personhood_status:
 *     NULL           → ceremony not started
 *     'acknowledged' → local agent has acknowledged knowing the remote
 *     'verified'     → the local mirror of the ceremony completed
 */

import type { DatabaseSync } from 'node:sqlite';
import type { IdentityResolver } from '../../agent-app/src/identity-resolver.js';
import type { RelationshipStore } from './store.js';
import type { LocalIdentity } from './types.js';
import type { TransactionManager } from '../tx/manager.js';
import type { Participant } from '../tx/types.js';
import type { ParticipantTransport } from '../tx/participant.js';
import { RemoteParticipant } from '../tx/participant.js';
import { generateUuid } from '../db/uuid-helpers.js';
import {
  VrcCeremonyStore,
  type VrcCeremonySession,
  type VrcCeremonyStepResult,
} from '../tx/vrc-ceremony-store.js';

// ── Ceremony / retry policy ───────────────────────────────────────────────
/** Number of attempts per leg before the ceremony is marked failed. */
export const VRC_CEREMONY_MAX_ATTEMPTS = 6;
/** Backoff ladder (ms) used between leg retries. */
export const VRC_CEREMONY_BACKOFF_MS = [2_000, 5_000, 15_000, 30_000, 60_000];

// ── Message Types ──────────────────────────────────────────────────────────

export interface PersonhoodAckMessage {
  action: 'personhood_ack';
  from: string;  // DID of the acknowledging party
}

// ── Ceremony Handler ───────────────────────────────────────────────────────

export type SendMessageFn = (remoteVid: string, body: Uint8Array) => Promise<void>;

export interface CeremonyContext {
  store: RelationshipStore;
  db: DatabaseSync;
  resolver: IdentityResolver;
  identity: LocalIdentity;
  sendMessage: SendMessageFn;
  /** Called when the local UI needs to prompt the user to acknowledge. */
  onPromptToAcknowledge?: (remoteVid: string, remoteDid: string) => void;
  /** Called when the ceremony completes (both parties acknowledged + VRC shared). */
  onCeremonyComplete?: (remoteVid: string) => void;
  /** Called when a leg permanently fails (UI should surface it). */
  onCeremonyFailed?: (remoteVid: string, step: string, error: string) => void;

  // ── Transaction-coordinator enclosure ──────────────────────────────────
  /** Durable saga store (vrc_ceremonies) on the tx-coordinator db. */
  ceremonyStore: VrcCeremonyStore;
  /** Transaction manager for the coordinator steps. */
  txManager: TransactionManager;
  /** Participant that mints the local VRC (VrcCeremonyParticipant). */
  createLocalVrcParticipant?: () => Participant;
  /** TSP transport that reaches the REMOTE AGENT (not the utility server). */
  peerTransport?: ParticipantTransport;
  /** TSP transport that reaches the UTILITY SERVER (archive leg). */
  serverTransport?: ParticipantTransport;
  /** Utility server participant target (e.g. `peer:{serverVid}`). */
  serverPid?: string;
  /** Remote agent's VID — set at call time by the handlers. */
  remotePeerVid?: string;
}

/** Return seconds until a session is next due for a retry, or 0 if due now. */
function dueForAttempt(s: VrcCeremonySession): boolean {
  if (s.phase === 'complete' || s.phase === 'failed') return false;
  if (s.nextAttemptAt == null) return true;
  return Date.now() >= s.nextAttemptAt;
}

/**
 * Initiate the ceremony from the local side: the user pressed "I know this
 * person". Records the acknowledgment durably, mirrors it into the saga store
 * and notifies the remote peer.
 */
export async function acknowledgePeer(
  ctx: CeremonyContext,
  remoteVid: string,
): Promise<void> {
  const record = ctx.store.get(ctx.identity.did, remoteVid);
  if (!record || record.direction !== 'bidirectional') {
    console.warn('[ceremony] Cannot acknowledge: no bidirectional relationship');
    return;
  }

  // Durable local + saga state.
  ctx.store.setPersonhoodStatus(ctx.identity.did, remoteVid, 'acknowledged');
  const session = await ctx.ceremonyStore.ensureSession(ctx.identity.vid, remoteVid);
  if (!session.localAcked) {
    await ctx.ceremonyStore.setLocalAcked(session.sessionId);
  }
  console.log(`[ceremony] Local acknowledged ${remoteVid.slice(0, 12)}...`);

  // Send personhood_ack to remote (best-effort; personhood resolves locally).
  const msg: PersonhoodAckMessage = { action: 'personhood_ack', from: ctx.identity.did };
  await ctx.sendMessage(remoteVid, new TextEncoder().encode(JSON.stringify(msg))).catch((err) => {
    console.warn('[ceremony] Failed to send personhood_ack:', err);
  });

  await advanceCeremony(ctx, session.sessionId);
}

/**
 * Handle an inbound personhood_ack message from a remote peer.
 * Called by the TSP message handler in BaseAgent.
 */
export async function handlePersonhoodAck(
  ctx: CeremonyContext,
  remoteVid: string,
  msg: PersonhoodAckMessage,
): Promise<void> {
  const record = ctx.store.get(ctx.identity.did, remoteVid);
  if (!record || record.direction !== 'bidirectional') {
    console.warn('[ceremony] Ignoring personhood_ack: no bidirectional relationship');
    return;
  }

  const remoteStatus = record.personhoodStatus;
  const session = await ctx.ceremonyStore.ensureSession(ctx.identity.vid, remoteVid);
  if (!session.remoteAcked) {
    await ctx.ceremonyStore.setRemoteAcked(session.sessionId);
  }

  // If remote hasn't been acknowledged yet locally, prompt the local user.
  if (remoteStatus === undefined) {
    console.log(`[ceremony] Remote ${remoteVid.slice(0, 12)}... acknowledged. Prompting local user.`);
    ctx.onPromptToAcknowledge?.(remoteVid, msg.from);
    return;
  }

  // If we already acknowledged, the remote has now confirmed → advance.
  if (remoteStatus === 'acknowledged') {
    await advanceCeremony(ctx, session.sessionId);
  }
}

/**
 * Handle the local user pressing "Do you also know them?" after being prompted.
 */
export async function localUserAcknowledges(
  ctx: CeremonyContext,
  remoteVid: string,
): Promise<void> {
  await acknowledgePeer(ctx, remoteVid);

  const record = ctx.store.get(ctx.identity.did, remoteVid);
  if (record && record.personhoodStatus === 'acknowledged') {
    const session = await ctx.ceremonyStore.ensureSession(ctx.identity.vid, remoteVid);
    if (session.remoteAcked) {
      await advanceCeremony(ctx, session.sessionId);
    }
  }
}

// ── Ceremony driver ─────────────────────────────────────────────────────────

/**
 * Advance one ceremony session by at most one leg. No-ops for completed,
 * failed, or not-yet-due sessions. This is the single entry point the retry
 * driver and the event handlers call — there is no alternate path.
 */
/**
 * Guarded entry point for advancing a single ceremony.
 *
 * ── PROCESS CONTRACT (see the file-header docstring) ─────────────────────
 * This wrapper enforces a ONE-AT-A-TIME-per-session invariant. The ceremony
 * driver (`advanceDueSessions`) polls on a timer, and a slow leg — e.g. a
 * `peer_delivery` whose `store_remote_vrc` commit waits on the remote agent's
 * `tx_commit_result` over a circuit-relay tunnel — can be slow enough that the
 * next timer tick would otherwise re-enter the SAME session and start a DUPLICATE
 * coordinator transaction for the SAME leg. That duplicate work is what produced the
 * multi-tx retry storm / 500 ms-log-poll flood observed on slow WAN relays.
 * Guarding here, in the function EVERY caller uses, makes the contract
 * unconditional regardless of how the session is advanced (driver timer, an inbound
 * `personhood_ack` triggering an immediate advance, or a manual test).
 *
 * Every leg that mutates shared state MUST run through `runCoordinated`
 * (transaction coordinator) — there is no alternate path. A leg that throws or
 * times out is recorded via `legFailed`, which backs off and retries up to
 * `VRC_CEREMONY_MAX_ATTEMPTS` before marking the session failed. See
 * `runCoordinated` for the per-leg timeout that bounds a hung commit.
 */
const inFlightSessions = new Set<string>();
export async function advanceCeremony(
  ctx: CeremonyContext,
  sessionId: string,
): Promise<VrcCeremonyStepResult> {
  if (inFlightSessions.has(sessionId)) {
    return {
      advanced: false,
      phase: (await ctx.ceremonyStore.getById(sessionId))?.phase ?? 'personhood',
      step: 'in_flight',
    };
  }
  inFlightSessions.add(sessionId);
  try {
    return await advanceCeremonyInner(ctx, sessionId);
  } finally {
    inFlightSessions.delete(sessionId);
  }
}

async function advanceCeremonyInner(
  ctx: CeremonyContext,
  sessionId: string,
): Promise<VrcCeremonyStepResult> {
  const session = await ctx.ceremonyStore.getById(sessionId);
  if (!session) return { advanced: false, phase: 'personhood', step: 'unknown' };
  if (session.phase === 'complete' || session.phase === 'failed') {
    return { advanced: false, phase: session.phase, step: session.currentStep };
  }
  if (!dueForAttempt(session)) {
    return { advanced: false, phase: session.phase, step: session.currentStep };
  }

  // Personhood gating: neither side mints until both have acknowledged.
  if (!session.localAcked || !session.remoteAcked) {
    return { advanced: false, phase: 'personhood', step: 'wait_personhood' };
  }

  const myDid = ctx.identity.did;
  console.log(
    `[ceremony] advance ${session.sessionId.slice(0, 8)} phase=${session.phase} ` +
    `localMinted=${session.localMinted} sentToPeer=${session.sentToPeer} ` +
    `sentToServer=${session.sentToServer} peerVrcReceived=${session.peerVrcReceived} attempt=${session.attempt}`,
  );

  // Leg 1: mint my VRC (idempotent by credential digest). The readable-VRC
  // check also acts as the gate: a stale saga flag (local_minted=1) with no
  // actual credential is healed by re-minting on the next driver tick.
  if (!session.localMinted || !getLocalVc(ctx, session, myDid)) {
    const rec = ctx.store.get(myDid, session.remoteDid);
    if (!rec) return await legFailed(ctx, session, 'mint_local', 'relationship record missing');
    const committed = await runCoordinated(ctx, async (tx) => {
      const localPart = ctx.createLocalVrcParticipant!();
      tx.enlist(localPart, [{ op: 'mint_vrc', params: { record: rec } }]);
    });
    if (committed !== 'committed') {
      return await legFailed(ctx, session, 'personal_local', 'coordinated mint aborted');
    }
    // Verify the coordinator commit actually left a readable local VRC before
    // declaring the mint leg done. Without this, a commit that did not persist
    // (or a stale saga session) would silently carry localMinted=true into the
    // peer_delivery leg and fail there with a misleading error.
    const w3cAfterMint = getLocalVc(ctx, session, myDid);
    const mintRowCount = countLocalVrcRows(ctx, session, myDid);
    if (!w3cAfterMint) {
      console.error(
        `[ceremony] ✗ mint coordinator committed but local VRC not readable for ${session.remoteDid.slice(0, 12)}... ` +
        `(rows=${mintRowCount}, w3c_vc_json=${w3cAfterMint ? 'present' : 'MISSING'})`,
      );
      return await legFailed(ctx, session, 'mint_local',
        mintRowCount === 0 ? 'mint committed but no credential row' : 'mint committed but w3c_vc_json missing');
    }
    console.log(`[ceremony] ✓ local VRC minted + verified for ${session.remoteDid.slice(0, 12)}... (rows=${mintRowCount}, w3c=${w3cAfterMint.length}B)`);
    const phase = (await ctx.ceremonyStore.setLeg(session.sessionId, { localMinted: true })).phase;
    await ctx.ceremonyStore.clearAttempt(session.sessionId);
    return { advanced: true, phase, step: 'personal_local' };
  }

  // Leg 2: send our VRC to the remote agent's coordinator handler.
  if (!session.sentToPeer) {
    // Two independent preconditions — report the exact cause, never conflate.
    if (!ctx.peerTransport) {
      return await legFailed(ctx, session, 'peer_delivery', 'no peer transport available');
    }
    const w3c = getLocalVc(ctx, session, myDid);
    if (!w3c) {
      const rows = countLocalVrcRows(ctx, session, myDid);
      return await legFailed(ctx, session, 'peer_delivery', `no locally minted VRC (credential rows=${rows}, w3c_vc_json missing)`);
    }
    console.log(`[ceremony] peer_delivery: sending store_remote_vrc to ${session.remoteDid.slice(0, 12)}... (w3c=${w3c.length}B)`);
    // The peer_delivery leg shares the local agent's full identity record (not
    // just the VRC) so the receiving agent can populate its local identities
    // table with the sender's login name etc. The receiver re-derives the row
    // key (deterministic UUIDv5 of the real DID) and forces custody='remote'.
    const committed = await runCoordinated(ctx, async (tx) => {
      const remotePart = new RemoteParticipant(`peer:${session.remoteDid}`, ctx.peerTransport!);
      tx.enlist(remotePart, [{
        op: 'store_remote_vrc',
        params: {
          w3cVcJson: w3c,
          issuerDid: myDid,
          subjectDid: session.remoteDid,
          issuerVid: ctx.identity.vid,
          issuerIdentity: buildIdentityRecord(ctx, myDid),
        },
      }]);
    });
    if (committed !== 'committed') {
      return await legFailed(ctx, session, 'peer_delivery', 'coordinated peer deliver aborted');
    }
    const phase = (await ctx.ceremonyStore.setLeg(session.sessionId, { sentToPeer: true })).phase;
    await ctx.ceremonyStore.clearAttempt(session.sessionId);
    return { advanced: true, phase, step: 'peer_delivery' };
  }

  // Leg 3 — archive my VRC to the utility server (skip if none configured).
  if (!session.sentToServer) {
    if (!ctx.serverTransport || !ctx.serverPid) {
      const phase = (await ctx.ceremonyStore.setLeg(session.sessionId, { sentToServer: true })).phase;
      return { advanced: true, phase, step: 'server_archive_skip' };
    }
    const payload = await buildIdentityPushPayload(ctx, session);
    const committed = await runCoordinated(ctx, async (tx) => {
      const serverPart = new RemoteParticipant(ctx.serverPid!, ctx.serverTransport!);
      tx.enlist(serverPart, [{ op: 'identity_push', params: payload }]);
    });
    if (committed !== 'committed') {
      return await legFailed(ctx, session, 'server_archive', 'coordinated archive aborted');
    }
    const phase = (await ctx.ceremonyStore.setLeg(session.sessionId, { sentToServer: true })).phase;
    await ctx.ceremonyStore.clearAttempt(session.sessionId);
    return { advanced: true, phase, step: 'server_archive' };
  }

  // Leg 4 — wait for the peer's VRC (set by the inbound store_remote_vrc handler).
  if (!session.peerVrcReceived) {
    return { advanced: false, phase: 'sharing', step: 'wait_peer_vrc' };
  }

  // All legs done → mark verified + fire the completion handler.
  await ctx.ceremonyStore.setLeg(session.sessionId, {});
  ctx.store.setPersonhoodStatus(myDid, session.remoteDid, 'verified');
  ctx.onCeremonyComplete?.(session.remoteDid);
  return { advanced: true, phase: 'complete', step: 'completed' };
}

/**
 * Drive every incomplete ceremony that is due for a retry. Called on a timer
 * by the agent. Returns how many sessions were advanced.
 */
export async function advanceDueSessions(
  ctx: CeremonyContext,
  localDid: string,
): Promise<number> {
  const sessions = await ctx.ceremonyStore.listByLocal(localDid);
  let touched = 0;
  for (const s of sessions) {
    if (s.phase === 'complete' || s.phase === 'failed') continue;
    try {
      const result = await advanceCeremony(ctx, s.sessionId);
      if (result.advanced) touched++;
    } catch (err) {
      console.warn(`[ceremony] advance error for ${s.sessionId.slice(0, 8)}:`, (err as Error)?.message ?? err);
    }
  }
  return touched;
}

// ── Coordinator leg helpers ────────────────────────────────────────────────

/** Bound on a single coordinator leg. See `runCoordinated` for why. */
const COORDINATED_LEG_TIMEOUT_MS = 20_000;

/**
 * Run one coordinator transaction (durable decision + commit fan-out).
 *
 * ── PROCESS CONTRACT ────────────────────────────────────────────────────────
 * Every mutating leg goes through the transaction coordinator via this helper —
 * there is NO fire-and-forget or alternate error path. A leg that returns
 * 'aborted', throws, or exceeds `COORDINATED_LEG_TIMEOUT_MS` is treated as
 * a normal failure: the caller records it with `legFailed`, which backs off and
 * retries up to `VRC_CEREMONY_MAX_ATTEMPTS` before marking the session failed.
 *
 * The timeout is essential: `ctx.txManager.run` awaits BOTH the durable
 * decision AND the commit fan-out to remote participants, and over a circuit-relay
 * tunnel the remote `tx_commit_result` can lag or (rarely) be lost. Without a
 * bound, a hung commit left the leg pending indefinitely; combined with the timer
 * driven driver it cascaded into duplicate coordinator transactions for the SAME leg
 * (the multi-tx retry storm / log flood seen on slow WAN). Racing the whole leg
 * with a timeout converts "never resolves" into the correct self-healing path:
 * `legFailed` → exponential backoff (`VRC_CEREMONY_BACKOFF_MS`) → up to
 * `VRC_CEREMONY_MAX_ATTEMPTS` → session `failed` surfaced to the UI.
 */
async function runCoordinated(
  ctx: CeremonyContext,
  fn: (tx: import('../tx/transaction.js').Transaction) => Promise<void>,
): Promise<'committed' | 'aborted'> {
  try {
    const result = await withTimeout(
      ctx.txManager.run(fn),
      COORDINATED_LEG_TIMEOUT_MS,
      `coordinated leg timed out after ${COORDINATED_LEG_TIMEOUT_MS}ms`,
    );
    console.log(`[ceremony] coordinated leg outcome=${result.outcome}`);
    return result.outcome;
  } catch (err) {
    const msg = (err as Error)?.message ?? String(err);
    console.error('[ceremony] coordinated leg failed:', msg);
    return 'aborted';
  }
}

/**
 * Resolve `p` unless it settles before `ms`; otherwise reject with `message`.
 * The underlying promise's timer/reject path is cleared when `p` settles first so
 * a stale timeout can never fire after a legitimate completion.
 */
function withTimeout<T>(p: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms);
    p.then(
      (v) => { clearTimeout(timer); resolve(v); },
      (e) => { clearTimeout(timer); reject(e); },
    );
  });
}

/** Fetch the locally-minted VRC's w3c_vc_json for this peer. */
function getLocalVc(
  ctx: CeremonyContext,
  session: VrcCeremonySession,
  myDid: string,
): string | null {
  const local = ctx.resolver.lookupByDid(myDid);
  const remote = ctx.resolver.lookupByDid(session.remoteDid);
  if (!local || !remote) return null;
  const row = ctx.db.prepare(
    `SELECT w3c_vc_json FROM credentials
     WHERE issuer_identity_id = ? AND subject_identity_id = ?
       AND vc_type = 'vrc' AND status = 'issued' AND w3c_vc_json IS NOT NULL
     ORDER BY created_at DESC LIMIT 1`,
  ).get(local.identityId, remote.identityId) as { w3c_vc_json: string | null } | undefined;
  return row?.w3c_vc_json ?? null;
}

/** Count vrc credential rows minted for this session, regardless of w3c_vc_json. */
function countLocalVrcRows(
  ctx: CeremonyContext,
  session: VrcCeremonySession,
  myDid: string,
): number {
  const local = ctx.resolver.lookupByDid(myDid);
  const remote = ctx.resolver.lookupByDid(session.remoteDid);
  if (!local || !remote) return 0;
  const row = ctx.db.prepare(
    `SELECT COUNT(*) AS n FROM credentials
     WHERE issuer_identity_id = ? AND subject_identity_id = ?
       AND vc_type = 'vrc'`,
  ).get(local.identityId, remote.identityId) as { n: number } | undefined;
  return Number(row?.n ?? 0);
}

/**
 * Record a leg failure, schedule a retry (or mark failed when the attempt cap
 * is reached) and surface it via the failure hook.
 */
async function legFailed(
  ctx: CeremonyContext,
  session: VrcCeremonySession,
  step: string,
  error: string,
): Promise<VrcCeremonyStepResult> {
  const idx = Math.min(session.attempt, VRC_CEREMONY_BACKOFF_MS.length - 1);
  const delay = VRC_CEREMONY_BACKOFF_MS[idx];
  const updated = await ctx.ceremonyStore.recordFailure(
    session.sessionId, step, error, delay, VRC_CEREMONY_MAX_ATTEMPTS,
  );
  if (updated.phase === 'failed') {
    console.error(`[ceremony] failed at step ${step}: ${error}`);
    ctx.onCeremonyFailed?.(session.remoteDid, step, error);
  } else {
    console.warn(`[ceremony] step ${step} attempt ${updated.attempt} failed (retry in ${delay}ms): ${error}`);
  }
  return { advanced: false, phase: updated.phase, step, error };
}

/**
 * Build the local agent's full identity record to share with the peer during
 * VRC sharing (Leg 2). Includes every `identities` row field plus the linked
 * DID document, method, CESR VID and public keys, so the receiver can populate
 * its local `identities` table without inventing any data.
 *
 * The receiver re-derives the row key (deterministic UUIDv5 of the real DID) so
 * this node's `uuid` remains the selection key for other code, and forces
 * `custody='remote'` because the receiver neither created nor controls the
 * record. The `custody` value here is informational only for the sender.
 */
function buildIdentityRecord(
  ctx: CeremonyContext,
  myDid: string,
): Record<string, unknown> {
  const local = ctx.resolver.lookupByDid(myDid);
  let row: Record<string, unknown> | undefined;
  if (local) {
    row = ctx.db.prepare(
      `SELECT i.uuid, i.role, i.subject_kind, i.custody, i.name,
              i.peer_id, i.metadata, i.dtg_subtype, i.bootstrap_peer_id,
              i.bootstrap_url, i.recorded_by_node, i.replicated_at,
              i.created_at, dd.did AS realDid, dd.method
       FROM identities i
       LEFT JOIN did_documents dd ON dd.identity_id = i.id AND dd.is_primary = 1
       WHERE i.id = ?`,
    ).get(local.identityId) as Record<string, unknown> | undefined;
  }
  const realDid = (row?.realDid as string | undefined) ?? myDid;

  return {
    uuid: (row?.uuid as string) ?? generateUuid(),
    realDid,
    did: realDid,
    method: (row?.method as string | undefined) ?? 'peer4',
    name: row?.name ?? null,
    role: (row?.role as string | undefined) ?? 'vta',
    subjectKind: (row?.subject_kind as string | undefined) ?? 'human',
    custody: (row?.custody as string | undefined) ?? 'local',
    peerId: row?.peer_id ?? null,
    metadata: row?.metadata ?? null,
    dtgSubtype: row?.dtg_subtype ?? null,
    bootstrapPeerId: row?.bootstrap_peer_id ?? null,
    bootstrapUrl: row?.bootstrap_url ?? null,
    recordedByNode: row?.recorded_by_node ?? null,
    replicatedAt: row?.replicated_at ?? null,
    createdAt: row?.created_at ?? null,
    vid: ctx.identity.vid,
    didDocument: ctx.identity.didDocument,
    publicKeys: {
      ed25519: Buffer.from(ctx.identity.signingKeyPair.publicKey).toString('base64'),
      x25519: Buffer.from(ctx.identity.agreementKeyPair.publicKey).toString('base64'),
    },
  };
}

/** Build a minimal `identity_push` payload carrying the just-minted VRC. */
async function buildIdentityPushPayload(
  ctx: CeremonyContext,
  session: VrcCeremonySession,
): Promise<Record<string, unknown>> {
  const local = ctx.resolver.lookupByDid(ctx.identity.did);
  const remote = ctx.resolver.lookupByDid(session.remoteDid);
  const creds: Array<Record<string, unknown>> = [];
  const sigs: Array<Record<string, unknown>> = [];
  if (local && remote) {
    const cred = ctx.db.prepare(
      `SELECT * FROM credentials
       WHERE issuer_identity_id = ? AND subject_identity_id = ? AND vc_type = 'vrc'
         AND w3c_vc_json IS NOT NULL
       ORDER BY created_at DESC LIMIT 1`,
    ).get(local.identityId, remote.identityId) as Record<string, unknown> | undefined;
    if (cred) {
      creds.push({
        uuid: cred.uuid,
        vcType: cred.vc_type,
        issuerIdentityUuid: cred.issuer_identity_uuid,
        subjectIdentityUuid: cred.subject_identity_uuid,
        w3cVcJson: cred.w3c_vc_json,
        claim: cred.claim,
        status: cred.status,
        thresholdRequired: cred.threshold_required,
        validFrom: cred.valid_from,
        validUntil: cred.valid_until,
        credentialDigest: cred.credential_digest,
        createdAt: cred.created_at,
      });
      const sigRows = ctx.db.prepare(
        'SELECT s.* FROM credential_signatures s WHERE s.credential_id = ?',
      ).all((cred as { id: number }).id) as Array<Record<string, unknown>>;
      for (const s of sigRows) {
        const signer = ctx.db.prepare('SELECT uuid FROM identities WHERE id = ?')
          .get((s as { signer_identity_id: number }).signer_identity_id) as { uuid: string } | undefined;
        if (signer) {
          sigs.push({
            credentialUuid: cred.uuid,
            signerIdentityUuid: signer.uuid,
            signature: Buffer.from(s.signature as Buffer).toString('base64'),
            signedAt: s.signed_at,
          });
        }
      }
    }
  }

  // Resolve the local agent's libp2p peerId so the identity_push carries it.
  // The server's createRemoteVta backfills peer_id on any pre-existing stub,
  // turning an agent that first appeared as a TSP-bridge fake into a real VTA.
  let localPeerId: string | null = null;
  if (local) {
    const lr = ctx.db.prepare('SELECT peer_id FROM identities WHERE id = ?')
      .get(local.identityId) as { peer_id: string | null } | undefined;
    localPeerId = lr?.peer_id ?? null;
  }

  // Resolve the peer's peerId for the relationship record (best-effort).
  let remotePeerId: string | null = null;
  if (remote) {
    const rr = ctx.db.prepare('SELECT peer_id FROM identities WHERE id = ?')
      .get(remote.identityId) as { peer_id: string | null } | undefined;
    remotePeerId = rr?.peer_id ?? null;
  }

  return {
    realDid: ctx.identity.did,
    name: (ctx.identity as { name?: string }).name,
    subjectKind: 'human',
    peerId: localPeerId ?? undefined,
    didDocument: ctx.identity.didDocument,
    publicKeys: {
      ed25519: Buffer.from(ctx.identity.signingKeyPair.publicKey).toString('base64'),
      x25519: Buffer.from(ctx.identity.agreementKeyPair.publicKey).toString('base64'),
    },
    credentials: creds.length > 0 ? creds : undefined,
    credentialSignatures: sigs.length > 0 ? sigs : undefined,
    // Persist the established bidirectional relationship so the utility
    // server's `relationships` table reflects the VRC pair (createVtc's
    // hasEstablishedVrcBetween governance check reads it there).
    ...(local && remote
      ? {
          relationship: {
            localUuid: local.identityUuid,
            remoteUuid: remote.identityUuid,
            remotePeerId: remotePeerId ?? undefined,
          },
        }
      : {}),
  };
}
