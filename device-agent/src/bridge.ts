/**
 * UI <-> device-agent bridge (S3): the typed request/response contract the
 * WebView UI uses to drive the embedded Node agent. The UI sends a request over
 * the shell's event bridge; the agent dispatches it to a `TrustStack` domain
 * call and returns a response. Keep it small and explicit — one handler, no UI.
 */
import type { DeviceStack } from './index.js';

/** Requests the UI may send. Extend as the app needs more domains. */
export interface AgentRequest {
  id: string;
  op: string;
  /** Always a plain JSON object (the WebView posts `{ event, ...payload }`). */
  payload?: unknown;
}

export type AgentResponse =
  | { id: string; ok: true; result: unknown }
  | { id: string; ok: false; error: string };

type Handler = (stack: DeviceStack, payload: any) => Promise<unknown>;

/**
 * The single source of truth for the request → TrustStack domain-call mapping.
 * The embedded runtime (`device-shell/www/nodejs/index.js`) mirrors these with
 * camelCase wire names; keep the two in lockstep.
 */
export const HANDLERS: Record<string, Handler> = {
  // ── identity ──────────────────────────────────────────────────────────────
  'identity.current': (s) => s.identity.current(),
  'identity.sign': (s, p) => s.identity.sign(String(p?.message ?? '')),
  'identity.list': (s) => s.identity.list(),
  'identity.create': (s, p) => s.identity.create({ name: String(p?.name ?? ''), passphrase: String(p?.passphrase ?? ''), subjectKind: p?.subjectKind }),
  'identity.import': (s, p) => s.identity.import({ name: String(p?.name ?? ''), mnemonic: String(p?.mnemonic ?? ''), passphrase: String(p?.passphrase ?? '') }),
  'identity.activate': (s, p) => s.identity.activate({ name: String(p?.name ?? ''), passphrase: String(p?.passphrase ?? '') }),
  'identity.deactivate': (s) => s.identity.deactivate(),
  'identity.recoveryState': (s) => s.identity.recoveryState(),
  'identity.lookup': (s, p) => s.identity.lookup(String(p?.did ?? '')),

  // ── connectivity (liveness, relay, and the utility-server / VTN link) ─────
  'connectivity.health': (s) => s.connectivity.health(),
  'connectivity.ready': (s) => s.connectivity.ready(),
  'connectivity.status': (s) => s.connectivity.status(),
  'connectivity.refresh': (s) => s.connectivity.refresh(),
  'connectivity.connectUtility': (s, p) => s.connectivity.connectUtility(String(p?.oobi ?? '')),
  'connectivity.utilityStatus': (s) => s.connectivity.utilityStatus(),
  'connectivity.vtns': (s) => s.connectivity.vtns(),
  'connectivity.connectVtn': (s, p) => s.connectivity.connectVtn(String(p?.vtnKey ?? '')),
  'connectivity.pushIdentity': (s) => s.connectivity.pushIdentity(),
  'connectivity.networkProfile': (s) => s.connectivity.networkProfile(),
  'connectivity.explainFailure': (s, p) => s.connectivity.explainFailure(String(p?.operation ?? ''), p?.kind),

  // ── relationships (OOBI, connect ceremony, and the VRC checks — §5) ───────
  'relationships.oobi': (s) => s.relationships.oobi(),
  'relationships.connect': (s, p) => s.relationships.connect(String(p?.oobi ?? '')),
  'relationships.connectDiscovered': (s, p) => s.relationships.connectDiscovered(p),
  'relationships.reconnect': (s, p) => s.relationships.reconnect(String(p?.peerDid ?? '')),
  'relationships.duplicateNotice': (s, p) => s.relationships.duplicateNotice(String(p?.peerDid ?? '')),
  'relationships.list': (s) => s.relationships.list(),
  'relationships.get': (s, p) => s.relationships.get(String(p?.peerDid ?? '')),
  'relationships.disconnect': (s, p) => s.relationships.disconnect(String(p?.peerDid ?? '')),
  'relationships.acknowledge': (s, p) => s.relationships.acknowledge(String(p?.peerDid ?? '')),
  'relationships.ceremonyStatus': (s, p) => s.relationships.ceremonyStatus(String(p?.peerDid ?? '')),
  'relationships.resetCeremony': (s, p) => s.relationships.resetCeremony(String(p?.peerDid ?? '')),
  'relationships.verify': (s, p) => s.relationships.verify(String(p?.peerDid ?? '')),
  'relationships.vrc': (s, p) => s.relationships.vrc(String(p?.peerDid ?? '')),
  'relationships.dtgVrc': (s, p) => s.relationships.dtgVrc(String(p?.peerDid ?? '')),
  'relationships.graph': (s) => s.relationships.graph(),
  'relationships.debug': (s, p) => s.relationships.debug(String(p?.peerDid ?? '')),

  // ── messaging ─────────────────────────────────────────────────────────────
  'messaging.send': (s, p) => s.messaging.send(String(p?.peerDid ?? ''), String(p?.body ?? ''), p?.opts),
  'messaging.transcript': (s, p) => s.messaging.transcript(String(p?.peerDid ?? ''), p?.opts),
  'messaging.latest': (s, p) => s.messaging.latest(String(p?.peerDid ?? '')),
  'messaging.unread': (s, p) => s.messaging.unread(p?.opts),
  'messaging.clear': (s, p) => s.messaging.clear(String(p?.peerDid ?? '')),

  // ── names ─────────────────────────────────────────────────────────────────
  'names.register': (s, p) => s.names.register({ name: String(p?.name ?? ''), namespace: String(p?.namespace ?? ''), profileUuid: p?.profileUuid }),
  'names.resolve': (s, p) => s.names.resolve(String(p?.nameUri ?? '')),
  'names.revoke': (s, p) => s.names.revoke({ name: String(p?.name ?? ''), namespace: String(p?.namespace ?? '') }),
  'names.list': (s) => s.names.list(),

  // ── profiles ──────────────────────────────────────────────────────────────
  'profiles.list': (s) => s.profiles.list(),
  'profiles.create': (s, p) => s.profiles.create(p),
  'profiles.update': (s, p) => s.profiles.update(String(p?.uuid ?? ''), p),
  'profiles.remove': (s, p) => s.profiles.remove(String(p?.uuid ?? '')),
  'profiles.claims': (s, p) => s.profiles.claims(String(p?.profileUuid ?? '')),
  'profiles.addClaim': (s, p) => s.profiles.addClaim(p),
  'profiles.updateClaim': (s, p) => s.profiles.updateClaim(String(p?.claimUuid ?? ''), p),
  'profiles.removeClaim': (s, p) => s.profiles.removeClaim(String(p?.claimUuid ?? '')),
  'profiles.card': (s, p) => s.profiles.card(String(p?.profileUuid ?? ''), p?.requestedKeys),
  'profiles.syncStatus': (s) => s.profiles.syncStatus(),

  // ── credentials (VRCs, co-signatures, and invitations — §7) ───────────────
  'credentials.list': (s) => s.credentials.list(),
  'credentials.issue': (s, p) => s.credentials.issue(p),
  'credentials.verify': (s, p) => s.credentials.verify(p),
  'credentials.signatures': (s, p) => s.credentials.signatures(String(p?.uuid ?? '')),
  'credentials.revoke': (s, p) => s.credentials.revoke(String(p?.uuid ?? '')),
  'credentials.invitations': (s) => s.credentials.invitations(),
  'credentials.declineInvitation': (s, p) => s.credentials.declineInvitation(String(p?.uuid ?? '')),
  'credentials.acceptInvitation': (s, p) => s.credentials.acceptInvitation(String(p?.uuid ?? '')),
  'credentials.viewModels': (s, p) => s.credentials.viewModels(p?.filters),

  // ── communities (VTN/VTC, governance, and founding/invitation ceremonies) ─
  'communities.list': (s) => s.communities.list(),
  'communities.governanceDocs': (s) => s.communities.governanceDocs(),
  'communities.detail': (s, p) => s.communities.detail(String(p?.did ?? '')),
  'communities.checkName': (s, p) => s.communities.checkName(String(p?.name ?? '')),
  'communities.parents': (s) => s.communities.parents(),
  'communities.adminCandidates': (s) => s.communities.adminCandidates(),
  'communities.invite': (s, p) => s.communities.invite(String(p?.did ?? ''), { subjectDid: p?.subjectDid, subjectName: p?.subjectName, subjectIdentityUuid: p?.subjectIdentityUuid, taskContext: p?.taskContext }),
  'communities.create': (s, p) => s.communities.create(p),
  'communities.governanceProposals': (s) => s.communities.governanceProposals(),
  'communities.propose': (s, p) => s.communities.propose(p),
  'communities.approve': (s, p) => s.communities.approve(String(p?.proposalId ?? '')),
  'communities.ceremonyLog': (s) => s.communities.ceremonyLog(),
  'communities.ceremonyLogThread': (s, p) => s.communities.ceremonyLogThread(String(p?.threadId ?? '')),
  'communities.pendingCeremonies': (s) => s.communities.pendingCeremonies(),
  'communities.approveCeremony': (s, p) => s.communities.approveCeremony(String(p?.ceremonyId ?? '')),
  'communities.ceremony': (s, p) => s.communities.ceremony(String(p?.ceremonyId ?? '')),
  'communities.resetCeremony': (s, p) => s.communities.resetCeremony(String(p?.ceremonyId ?? '')),

  // ── contexts ──────────────────────────────────────────────────────────────
  'contexts.provision': (s, p) => s.contexts.provision(String(p?.contextId ?? ''), p?.options),
  'contexts.list': (s) => s.contexts.list(),
  'contexts.revoke': (s, p) => s.contexts.revoke(String(p?.contextId ?? '')),
  'contexts.get': (s, p) => s.contexts.get(String(p?.contextId ?? '')),
  'contexts.isExpired': (s, p) => s.contexts.isExpired(String(p?.contextId ?? '')),

  // ── delegations ───────────────────────────────────────────────────────────
  'delegations.list': (s) => s.delegations.list(),
  'delegations.create': (s, p) => s.delegations.create(p),
  'delegations.revoke': (s, p) => s.delegations.revoke(String(p?.uuid ?? '')),
};

/** Dispatch one UI request against the device agent. Never throws. */
export async function handleAgentRequest(stack: DeviceStack, req: AgentRequest): Promise<AgentResponse> {
  try {
    const handler = HANDLERS[req.op];
    if (!handler) return { id: req.id, ok: false, error: `unknown op: ${req.op}` };
    return { id: req.id, ok: true, result: await handler(stack, req.payload) };
  } catch (e) {
    return { id: req.id, ok: false, error: (e as Error).message };
  }
}
