/**
 * The real wiring for the relayed ceremony: the org instance's relationship
 * endpoints and the VTA layer's crypto. Kept separate from `relay-ceremony.ts`
 * (the pure state machine) so that module stays testable without the agent.
 */
import { shellAgentHost } from './shell-host.js';
import type { ConnectionSession, InstanceClient } from '@coactos/client-core';
import type { DtgCredentialVc, SignedHandshake } from '@coactos/vta-core';
import type { RelayCrypto, RelaySession, RelayTransport } from './relay-ceremony.js';

function toRelaySession(cs: ConnectionSession): RelaySession {
  const peer = cs.peer as { did: string; displayName: string } | null;
  return {
    id: cs.id,
    nonce: cs.nonce,
    instance: cs.instance,
    you: cs.you,
    peer: peer ? { did: peer.did, name: peer.displayName, rotationLog: cs.peerRotationLog ?? [] } : null,
    request: cs.request as SignedHandshake | null,
    accept: cs.accept as SignedHandshake | null,
    peerVrc: cs.peerVrc as DtgCredentialVc | null,
  };
}

export function realRelayTransport(api: InstanceClient, token: string): RelayTransport {
  return {
    create: (peerDid) => api.createConnection(token, peerDid).then((r) => toRelaySession(r.session)),
    join: (id) => api.connection(token, id).then((r) => toRelaySession(r.session)),
    get: (id) => api.connection(token, id).then((r) => toRelaySession(r.session)),
    sendRequest: (id, signed) => api.connectionStep(token, id, 'request', signed).then((r) => toRelaySession(r.session)),
    sendAccept: (id, signed) => api.connectionStep(token, id, 'accept', signed).then((r) => toRelaySession(r.session)),
    uploadVrc: (id, vc) => api.uploadConnectionVrc(token, id, vc).then((r) => toRelaySession(r.session)),
    received: (id) => api.connectionReceived(token, id).then((r) => toRelaySession(r.session)),
    pending: () => api.pendingConnections(token).then((r) => r.sessions.map(toRelaySession)),
  };
}

export const realRelayCrypto: RelayCrypto = {
  signRequest: (instance, session, nonce, to) =>
    shellAgentHost().signRelationshipMessage({ type: 'coactos-relationship-request', instance, session, nonce, to, method: 'relayed' }),
  signAccept: (instance, session, nonce, to, requestDigest) =>
    shellAgentHost().signRelationshipMessage({ type: 'coactos-relationship-accept', instance, session, nonce, to, method: 'relayed', requestDigest }),
  complete: (instance, session, nonce, peer, request, accept) =>
    shellAgentHost().completeRelationship({
      instance, session, nonce, method: 'relayed',
      peer: { did: peer.did, name: peer.name, rotationLog: peer.rotationLog },
      request, accept,
    }),
  keepPeerVrc: (vc, log) => shellAgentHost().keepPeerVrc(vc, log),
};