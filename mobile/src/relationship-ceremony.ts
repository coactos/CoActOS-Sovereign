/**
 * The offline, in-person VRC ceremony (D17) — pure device-side orchestration.
 *
 * The cryptography and credential minting live in `vta-core`
 * (`relationship-credential.ts`: signHandshake / verifyHandshake / buildPeerVrc)
 * and are reached through the embedded agent's `AgentHost`. This module supplies
 * the transport-agnostic flow: the identity packet, the initiator/responder
 * handshake steps, and completion — what the Connections UI drives over QR.
 *
 * No libp2p and no server here: it only needs two phones exchanging bytes.
 */
import {
  encodeRotationLogEntry,
  type DtgCredentialVc, type RelationshipMethod, type SignedHandshake,
} from '@coactos/vta-core';
import { shellAgentHost } from './shell-host.js';
import { encodeExchange } from './relationship-qr.js';
import type { CeremonyActions, IdentityPacket } from './connection-ceremony.js';

function b64(bytes: Uint8Array): string {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

/** Build this device's identity packet for a peer to scan. */
export async function myIdentityPacket(): Promise<IdentityPacket> {
  const vta = await shellAgentHost().getVta();
  if (!vta) throw new Error('No identity on this device yet.');
  const log = await shellAgentHost().rotationLog();
  return { did: vta.did, name: vta.name, rotationLog: log.map((e) => b64(encodeRotationLogEntry(e))) };
}

/** The QR frames a peer scans to read an identity packet. */
export function identityFrames(packet: IdentityPacket): string[] {
  return encodeExchange(packet);
}

/** Initiator: sign "I know this person" (the request/RFI). */
export async function signRequest(o: {
  nonce: string; session: string; to: string; method: RelationshipMethod;
}): Promise<SignedHandshake> {
  return shellAgentHost().signRelationshipMessage({
    type: 'coactos-relationship-request', instance: '', session: o.session, nonce: o.nonce,
    to: o.to, method: o.method,
  });
}

/** Responder: sign the accept/RFA over the request's digest. */
export async function signAccept(o: {
  nonce: string; session: string; to: string; method: RelationshipMethod; requestDigest: string;
}): Promise<SignedHandshake> {
  return shellAgentHost().signRelationshipMessage({
    type: 'coactos-relationship-accept', instance: '', session: o.session, nonce: o.nonce,
    to: o.to, method: o.method, requestDigest: o.requestDigest,
  });
}

/**
 * Both sides: verify both handshakes and mint this person's peer VRC (issuer
 * self, subject the peer). The returned VRC is then exchanged and stored on the
 * other side with `keepPeerVrc`.
 */
export async function complete(o: {
  nonce: string; session: string; method: RelationshipMethod;
  peer: IdentityPacket; request: SignedHandshake; accept: SignedHandshake;
}): Promise<DtgCredentialVc> {
  return shellAgentHost().completeRelationship({
    instance: '', session: o.session, nonce: o.nonce, method: o.method,
    peer: { did: o.peer.did, name: o.peer.name, rotationLog: o.peer.rotationLog },
    request: o.request, accept: o.accept,
  });
}

/** Store the other person's VRC about me (verified against their rotation log). */
export async function keepPeerVrc(vc: DtgCredentialVc, issuerRotationLog: string[]): Promise<void> {
  return shellAgentHost().keepPeerVrc(vc, issuerRotationLog);
}

/** The real VTA-layer actions, wired to `ConnectionCeremony` with method `in_person`. */
export const realCeremonyActions: CeremonyActions = {
  identity: () => myIdentityPacket(),
  signRequest: (n, s, to) => signRequest({ nonce: n, session: s, to, method: 'in_person' }),
  signAccept: (n, s, to, d) => signAccept({ nonce: n, session: s, to, method: 'in_person', requestDigest: d }),
  complete: (n, s, peer, req, acc) => complete({ nonce: n, session: s, method: 'in_person', peer, request: req, accept: acc }),
  keepPeerVrc,
};