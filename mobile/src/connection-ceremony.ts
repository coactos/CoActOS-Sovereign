/**
 * The offline, in-person VRC ceremony — a transport-agnostic state machine the
 * "Connect in person" screen drives. It moves the D17 artifacts (identity packet,
 * signed request/accept, minted VRCs) between two phones as chunked QR frames.
 *
 * Actions are injectable so the flow is unit-testable without a live agent; the
 * defaults are the real VTA-layer calls.
 */
import { encodeExchange, ExchangeDecoder } from './relationship-qr.js';
import { handshakeDigest, type DtgCredentialVc, type SignedHandshake } from '@coactos/vta-core';

/** What each person shows the other at the start of the ceremony (the QR packet). */
export interface IdentityPacket {
  did: string;
  name: string;
  /** base64-encoded rotation-log entries (the wire form the verifier expects). */
  rotationLog: string[];
}

/** The digest the accept must answer, also carried in the minted VRC claim. */
export function requestDigest(request: SignedHandshake): string {
  return handshakeDigest(request.message);
}

export type Role = 'initiator' | 'responder';

export type Step =
  | 'show-identity' | 'scan-identity'
  | 'show-request' | 'scan-request'
  | 'show-accept' | 'scan-accept'
  | 'show-vrc' | 'scan-vrc'
  | 'done' | 'failed';

/** Two identities meet: initiator shows first, responder scans first. */
const FLOW: Record<Role, Step[]> = {
  initiator: ['show-identity', 'scan-identity', 'show-request', 'scan-accept', 'show-vrc', 'done'],
  responder: ['scan-identity', 'show-identity', 'scan-request', 'show-accept', 'scan-vrc', 'done'],
};

/** "Step 2 of 5: ", or nothing where the exchange is over. */
export function stepNumber(role: Role, step: string): string {
  const i = FLOW[role].indexOf(step as Step);
  return i < 0 || step === 'done' ? '' : `Step ${i + 1} of ${FLOW[role].length - 1}: `;
}

export interface CeremonyActions {
  identity(): Promise<IdentityPacket>;
  signRequest(nonce: string, session: string, to: string): Promise<SignedHandshake>;
  signAccept(nonce: string, session: string, to: string, digest: string): Promise<SignedHandshake>;
  complete(nonce: string, session: string, peer: IdentityPacket, request: SignedHandshake, accept: SignedHandshake): Promise<DtgCredentialVc>;
  keepPeerVrc(vc: DtgCredentialVc, rotationLog: string[]): Promise<void>;
}

const newId = () => {
  const b = new Uint8Array(12);
  crypto.getRandomValues(b);
  let s = '';
  for (const x of b) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};

// ▲ types & actions — the class follows below.
export class ConnectionCeremony {
  readonly role: Role;
  step: Step;
  error: string | null = null;

  mine: IdentityPacket | null = null;
  theirs: IdentityPacket | null = null;
  nonce = '';
  session = '';

  private index = 0;
  private frames: string[] = [];
  private readonly expect = new ExchangeDecoder();
  private scanKind: 'identity' | 'request' | 'accept' | 'vrc' | null = null;
  private request: SignedHandshake | null = null;
  private accept: SignedHandshake | null = null;
  /** Our own VRC, minted as soon as both handshakes are in hand (before we keep theirs). */
  private myVrc: DtgCredentialVc | null = null;
  private busy = false;
  private readonly actions: CeremonyActions;

  constructor(role: Role, actions: CeremonyActions) {
    this.role = role;
    this.actions = actions;
    this.step = FLOW[role][0];
  }

  async start(): Promise<void> {
    try {
      this.mine = await this.actions.identity();
      await this.enter(this.step);
    } catch (e) { this.fail(e); }
  }

  get showing(): boolean { return this.step.startsWith('show-'); }

  /** Progress of the payload being scanned now (received/total frames), or null when idle. */
  get scanProgress(): { received: number; count: number } | null {
    return this.expect.progress();
  }

  framesToShow(): string[] { return this.showing ? this.frames : []; }

  async advance(): Promise<void> {
    if (!this.showing || this.busy) return;
    this.index += 1;
    this.step = FLOW[this.role][this.index];
    try { await this.enter(this.step); } catch (e) { this.fail(e); }
  }

  async scan(text: string): Promise<void> {
    if (!this.scanKind || this.busy) return;
    const decoded = this.expect.feed(text);
    if (decoded === undefined) return;
    this.busy = true;
    try {
      await this.onScanned(decoded);
    } finally {
      this.busy = false;
    }
  }

  private startScan(kind: 'identity' | 'request' | 'accept' | 'vrc'): void {
    this.scanKind = kind;
    this.expect.reset();
  }

  private async enter(step: Step): Promise<void> {
    this.scanKind = null;
    switch (step) {
      case 'show-identity': this.frames = encodeExchange(this.mine); break;
      case 'scan-identity': this.startScan('identity'); break;
      case 'show-request':
        this.nonce = newId(); this.session = newId();
        this.request = await this.actions.signRequest(this.nonce, this.session, this.theirs!.did);
        this.frames = encodeExchange(this.request);
        break;
      case 'scan-request': this.startScan('request'); break;
      case 'show-accept': {
        const req = this.request!;
        this.accept = await this.actions.signAccept(this.nonce, this.session, req.message.from, requestDigest(req));
        const vrc = await this.actions.complete(this.nonce, this.session, this.theirs!, req, this.accept);
        this.frames = encodeExchange({ accept: this.accept, vrc });
        break;
      }
      case 'scan-accept': this.startScan('accept'); break;
      case 'show-vrc': {
        // Minted earlier (at scan-accept), where the peer's VRC was already being kept.
        if (!this.myVrc) this.myVrc = await this.actions.complete(this.nonce, this.session, this.theirs!, this.request!, this.accept!);
        this.frames = encodeExchange({ vrc: this.myVrc });
        break;
      }
      case 'scan-vrc': this.startScan('vrc'); break;
      case 'done': break;
      default: break;
    }
  }

  private async onScanned(data: unknown): Promise<void> {
    this.scanKind = null;
    try {
      switch (this.step) {
        case 'scan-identity': {
          const p = data as IdentityPacket;
          if (!p?.did || !Array.isArray(p.rotationLog)) throw new Error('That is not an identity code.');
          this.theirs = p;
          break;
        }
        case 'scan-request':
          this.request = data as SignedHandshake;
          this.nonce = this.request.message.nonce;
          this.session = this.request.message.session;
          break;
        case 'scan-accept': {
          const b = data as { accept: SignedHandshake; vrc: DtgCredentialVc };
          this.accept = b.accept;
          // Mint our VRC first: completeRelationship() creates the relationship row that
          // keepPeerVrc() anchors to (it checks the row's rfa_reply_digest). Only after that
          // can we keep theirs.
          this.myVrc = await this.actions.complete(this.nonce, this.session, this.theirs!, this.request!, this.accept);
          await this.actions.keepPeerVrc(b.vrc, this.theirs!.rotationLog);
          break;
        }
        case 'scan-vrc': {
          const b = data as { vrc: DtgCredentialVc };
          await this.actions.keepPeerVrc(b.vrc, this.theirs!.rotationLog);
          break;
        }
        default: return;
      }
      this.index += 1;
      this.step = FLOW[this.role][this.index];
      await this.enter(this.step);
    } catch (e) { this.fail(e); }
  }

  private fail(e: unknown): void {
    this.error = (e as Error)?.message ?? String(e);
    this.step = 'failed';
  }
}