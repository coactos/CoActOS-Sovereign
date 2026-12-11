/**
 * The same-organization, HTTP-relayed VRC ceremony (D17, method `relayed`).
 *
 * Two members of one instance connect without meeting: the instance relays the
 * signed request, accept, and each person's VRC between them. The crypto is the
 * same TSP/D17 ceremony as in-person — only the transport differs (the instance
 * instead of QR).
 *
 * `transport` is the instance's relationship endpoints; `crypto` is the VTA
 * layer. Both are injectable so the flow is unit-testable.
 */
import type { DtgCredentialVc, SignedHandshake } from '@coactos/vta-core';
import { handshakeDigest } from '@coactos/vta-core';
import type { IdentityPacket } from './connection-ceremony.js';

export interface RelaySession {
  id: string;
  nonce: string;
  instance: string;
  you: 'initiator' | 'responder';
  peer: { did: string; name: string; rotationLog: string[] } | null;
  request: SignedHandshake | null;
  accept: SignedHandshake | null;
  /** The other person's VRC about you, while it waits. */
  peerVrc: DtgCredentialVc | null;
}

export interface RelayTransport {
  create(peerDid: string): Promise<RelaySession>;
  join(id: string): Promise<RelaySession>;
  get(id: string): Promise<RelaySession>;
  sendRequest(id: string, signed: SignedHandshake): Promise<RelaySession>;
  sendAccept(id: string, signed: SignedHandshake): Promise<RelaySession>;
  uploadVrc(id: string, vc: DtgCredentialVc): Promise<RelaySession>;
  received(id: string): Promise<RelaySession>;
  pending(): Promise<RelaySession[]>;
}

export interface RelayCrypto {
  signRequest(instance: string, session: string, nonce: string, to: string): Promise<SignedHandshake>;
  signAccept(instance: string, session: string, nonce: string, to: string, requestDigest: string): Promise<SignedHandshake>;
  complete(instance: string, session: string, nonce: string, peer: IdentityPacket, request: SignedHandshake, accept: SignedHandshake): Promise<DtgCredentialVc>;
  keepPeerVrc(vc: DtgCredentialVc, issuerRotationLog: string[]): Promise<void>;
}

export type RelayStep =
  | 'idle' | 'create' | 'sent-request' | 'accept' | 'accepted' | 'complete' | 'done' | 'failed';

export class RelayCeremony {
  step: RelayStep = 'idle';
  error: string | null = null;
  session: RelaySession | null = null;
  myVrc: DtgCredentialVc | null = null;

  readonly role: 'initiator' | 'responder';
  private readonly transport: RelayTransport;
  private readonly crypto: RelayCrypto;

  constructor(role: 'initiator' | 'responder', transport: RelayTransport, crypto: RelayCrypto) {
    this.role = role;
    this.transport = transport;
    this.crypto = crypto;
  }

  /** Initiator: start a connection to a member by DID. */
  async initiate(peerDid: string): Promise<void> {
    try {
      this.session = await this.transport.create(peerDid);
      this.step = 'create';
    } catch (e) { this.fail(e); }
  }

  /** Responder: pick up a pending session by id. */
  async join(id: string): Promise<void> {
    try {
      this.session = await this.transport.join(id);
      this.step = this.session.request ? 'accept' : 'idle';
    } catch (e) { this.fail(e); }
  }

  /** Initiator: sign and send the request. */
  async sendRequest(): Promise<void> {
    const s = this.require();
    try {
      const req = await this.crypto.signRequest(s.instance, s.id, s.nonce, s.peer!.did);
      this.session = await this.transport.sendRequest(s.id, req);
      this.step = 'sent-request';
    } catch (e) { this.fail(e); }
  }

  /** Responder: sign and send the accept (over the received request). */
  async sendAccept(): Promise<void> {
    const s = this.require();
    if (!s.request) { this.fail(new Error('No request to accept yet.')); return; }
    try {
      const digest = handshakeDigest(s.request.message);
      const acc = await this.crypto.signAccept(s.instance, s.id, s.nonce, s.peer!.did, digest);
      this.session = await this.transport.sendAccept(s.id, acc);
      this.step = 'complete';
    } catch (e) { this.fail(e); }
  }

  /** Either side: mint your VRC and upload it (after both handshakes are present). */
  async complete(): Promise<void> {
    const s = this.require();
    if (!s.request || !s.accept) { this.fail(new Error('The handshake is not complete.')); return; }
    try {
      this.myVrc = await this.crypto.complete(s.instance, s.id, s.nonce, s.peer!, s.request, s.accept);
      this.session = await this.transport.uploadVrc(s.id, this.myVrc);
      this.step = 'done';
    } catch (e) { this.fail(e); }
  }

  /** Either side: claim and keep the other person's VRC (when the instance holds it). */
  async claimPeerVrc(): Promise<void> {
    const s = this.require();
    if (!s.peerVrc || !s.peer) return;
    try {
      await this.crypto.keepPeerVrc(s.peerVrc, s.peer.rotationLog);
      this.session = await this.transport.received(s.id);
      this.step = 'done';
    } catch (e) { this.fail(e); }
  }

  private require(): RelaySession {
    if (!this.session) { this.fail(new Error('No relay session.')); throw new Error('No relay session.'); }
    return this.session;
  }

  private fail(e: unknown): void {
    this.error = (e as Error)?.message ?? String(e);
    this.step = 'failed';
  }
}

