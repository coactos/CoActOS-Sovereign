/**
 * The CoActOS app context: joins organizations and signs in to their
 * instances using keys provisioned from the person's VTA (via an AgentHost).
 * It never sees the VTA's root key.
 */
import {
  decodeRotationLogEntry,
  encodeRotationLogEntry,
  handshakeDigest,
  primitives,
  type AgentHost,
  type HandshakeMessage,
  type AppContextBundle,
  type RotationLogEntry,
} from '@coactos/vta-core';
import { CONTEXT_ID, linkFingerprint, parseCoactosLink, signedStatement, challengeIsFrom, type SignedPurpose } from './protocol.js';

/** How long a browser's delegated keys stay valid (it can be linked again after). */
const LINK_DELEGATION_DAYS = 90;

import { InstanceClient, type CeremonyView, type ConnectionSession, type IdentityPresentation } from './instance-client.js';
import { ChatEngine, type ChatStore } from './chat/chat-engine.js';

const b64 = (u: Uint8Array) => Buffer.from(u).toString('base64');
/** Renew the access token this long before it expires. */
const TOKEN_MARGIN_MS = 60_000;

export function encodeLog(log: RotationLogEntry[]): string[] {
  return log.map((e) => b64(encodeRotationLogEntry(e)));
}

export function decodeLog(encoded: string[]): RotationLogEntry[] {
  return encoded.map((e) => decodeRotationLogEntry(new Uint8Array(Buffer.from(e, 'base64'))));
}

export interface JoinedInstance {
  instance: string;
  orgName: string;
  role: 'founding_admin' | 'member';
}

export class CoactosClient {
  readonly #agent: AgentHost;
  readonly #fetch: typeof fetch | undefined;
  #bundle: AppContextBundle | null = null;
  readonly #tokens = new Map<string, { accessToken: string; expiresAt: number }>();

  constructor(agent: AgentHost, opts: { fetch?: typeof fetch } = {}) {
    this.#agent = agent;
    this.#fetch = opts.fetch;
  }

  client(instance: string): InstanceClient {
    return new InstanceClient(instance, this.#fetch);
  }

  async #context(): Promise<AppContextBundle> {
    if (!this.#bundle) this.#bundle = await this.#agent.provisionContext(CONTEXT_ID);
    return this.#bundle;
  }

  async #presentation(): Promise<IdentityPresentation & { bundle: AppContextBundle }> {
    const bundle = await this.#context();
    return { did: bundle.vtaDid, rotationLog: encodeLog(await this.#agent.rotationLog()), delegation: bundle.delegation, bundle };
  }

  /** Sign a challenge that `api` answered with, for that organization and no other. */
  #sign(api: InstanceClient, bundle: AppContextBundle, purpose: SignedPurpose, domain: string, nonce: string): string {
    if (!challengeIsFrom(api.baseUrl, domain)) {
      throw new Error(`${new URL(api.baseUrl).host} answers for another address, ${domain}, so nothing was signed. Check your organization's address.`);
    }
    const statement = signedStatement(purpose, domain, nonce, bundle.vtaDid);
    return b64(primitives.signEd25519(new TextEncoder().encode(statement), bundle.signingKeyPair.secretKey));
  }

  /** Act on a scanned/pasted coactos:// link: set up an organization or join one. */
  async useLink(rawLink: string, displayName: string): Promise<JoinedInstance> {
    const link = parseCoactosLink(rawLink);
    if (link.kind === 'setup') return this.setupOrganization(link.instance, link.token, displayName);
    if (link.kind === 'join') return this.join(link.instance, link.token, displayName);
    throw new Error(`A coactos://${link.kind} link is not how you join an organization.`);
  }

  async setupOrganization(instance: string, token: string, displayName: string): Promise<JoinedInstance> {
    const api = this.client(instance);
    const challenge = await api.setupChallenge(token);
    const p = await this.#presentation();
    const out = await api.setupEnroll({
      token, name: displayName, did: p.did, rotationLog: p.rotationLog, delegation: p.delegation,
      signature: this.#sign(api, p.bundle, 'setup', challenge.domain, challenge.nonce),
    });
    return { instance: api.baseUrl, orgName: out.orgName, role: 'founding_admin' };
  }

  async join(instance: string, token: string, displayName: string): Promise<JoinedInstance> {
    const api = this.client(instance);
    const p = await this.#presentation();
    const challenge = await api.challenge(p.did);
    const out = await api.join({
      token, name: displayName, did: p.did, rotationLog: p.rotationLog, delegation: p.delegation,
      nonce: challenge.nonce, signature: this.#sign(api, p.bundle, 'join', challenge.domain, challenge.nonce),
    });
    return { instance: api.baseUrl, orgName: out.orgName, role: 'member' };
  }

  /** Submit an application to join (the /apply ceremony): sign with your context key. */
  async applyToJoin(instance: string, token: string, displayName: string): Promise<{ instance: string; orgName: string; applied: boolean }> {
    const api = this.client(instance);
    const p = await this.#presentation();
    const challenge = await api.challenge(p.did);
    const out = await api.applyToJoin({
      token, name: displayName, did: p.did, rotationLog: p.rotationLog, delegation: p.delegation,
      nonce: challenge.nonce, signature: this.#sign(api, p.bundle, 'apply', challenge.domain, challenge.nonce),
    });
    return { instance: api.baseUrl, orgName: out.orgName, applied: out.applied };
  }

  /** A valid access token for the instance, signing in again with the context key when needed. */
  async accessToken(instance: string): Promise<string> {
    const api = this.client(instance);
    const cached = this.#tokens.get(api.baseUrl);
    if (cached && cached.expiresAt - TOKEN_MARGIN_MS > Date.now()) return cached.accessToken;
    const bundle = await this.#context();
    const challenge = await api.challenge(bundle.vtaDid);
    const res = await api.login({
      did: bundle.vtaDid, nonce: challenge.nonce, delegation: bundle.delegation,
      signature: this.#sign(api, bundle, 'login', challenge.domain, challenge.nonce),
    });
    this.#tokens.set(api.baseUrl, { accessToken: res.accessToken, expiresAt: Date.parse(res.expiresAt) });
    return res.accessToken;
  }

  /**
   * Approve a browser that asked to be linked (coactos://link?… scanned on the
   * phone). Check `fingerprint` matches what the browser shows before calling.
   */
  /** What the phone shows before approving a browser: its label and the code computed here from its keys. */
  async linkPreview(instance: string, sessionId: string) {
    const session = await this.client(instance).linkSession(sessionId);
    const keys = linkKeys(session);
    return { ...session, fingerprint: linkFingerprint(primitives.sha256, keys.authKey, keys.chatKey) };
  }

  /**
   * Approve a browser by **delegating its own keys** to this VTA: a stack
   * `DelegationCredential` signed by the VTA's root key, naming the browser's sign-in
   * and chat keys. The instance verifies it like any other credential, so "this
   * browser may act for me" is a verifiable credential rather than a server flag.
   * Phone only.
   */
  async approveLink(instance: string, sessionId: string): Promise<{ deviceId: string; label: string; expiresAt: string }> {
    const api = this.client(instance);
    const session = await api.linkSession(sessionId);
    if (session.status !== 'pending') throw new Error(session.status === 'expired' ? 'This link request expired.' : 'This browser is already linked.');
    const keys = linkKeys(session);
    if (!keys.chatKey) throw new Error('That browser did not offer a chat key, so it cannot be linked.');
    const delegation = await this.#agent.delegateDeviceKeys({
      contextId: CONTEXT_ID,
      signingPublicKey: keys.authKey,
      agreementPublicKey: keys.chatKey,
      validUntil: Math.floor(Date.now() / 1000) + LINK_DELEGATION_DAYS * 86_400,
    });
    return api.approveLink(await this.accessToken(instance), sessionId, { delegation });
  }

  /**
   * Make a team/project formal (a VTC under the organization), signing the
   * founding statement with this device's CoActOS key. Phone only.
   */
  async formalizeGroup(instance: string, circleId: string) {
    const api = this.client(instance);
    const bundle = await this.#context();
    const ch = await api.challenge(bundle.vtaDid);
    const signature = this.#sign(api, bundle, 'formalize', ch.domain, `${ch.nonce}:${circleId}`);
    return api.formalizeCircle(await this.accessToken(instance), circleId, { nonce: ch.nonce, signature });
  }

  // ── the directory and petitions (P10) ───────────────────────────────────

  /** This instance's listed Spaces. Public. */
  directory(instance: string) {
    return this.client(instance).directory();
  }

  /** One Space as its landing page shows it. Public. */
  spaceListing(instance: string, idOrDid: string) {
    return this.client(instance).spaceListing(idOrDid);
  }

  /**
   * Opt in: publish this Space's public listing. An admin act, signed on the phone —
   * the listing itself is then signed by the Space (its VTC key). Phone only.
   */
  async listSpace(instance: string, circleId: string, opts: { title?: string; purpose?: string } = {}) {
    const api = this.client(instance);
    const bundle = await this.#context();
    const ch = await api.challenge(bundle.vtaDid);
    const signature = this.#sign(api, bundle, 'listing', ch.domain, `${ch.nonce}:${circleId}`);
    return api.setSpaceListing(await this.accessToken(instance), circleId, { ...opts, nonce: ch.nonce, signature });
  }

  /** Opt out: withdraw the listing. Admin only. */
  async unlistSpace(instance: string, circleId: string) {
    return this.client(instance).unlistSpace(await this.accessToken(instance), circleId);
  }

  /**
   * Ask to join a Space by petition. Anyone with an account here may ask; whether the
   * Space takes petitions, and how many of its members must endorse one, is its own
   * governance — the Space still decides, and an accepted petition admits through the
   * ordinary credentialled path. Phone only.
   */
  async petitionToJoin(instance: string, circleId: string, message?: string) {
    const api = this.client(instance);
    const bundle = await this.#context();
    const ch = await api.challenge(bundle.vtaDid);
    const signature = this.#sign(api, bundle, 'petition', ch.domain, `${ch.nonce}:${circleId}`);
    return api.filePetition(await this.accessToken(instance), circleId, {
      ...(message ? { message } : {}), nonce: ch.nonce, signature,
    });
  }

  /** Endorse someone's petition to join a Space you are in. Phone only. */
  async endorsePetition(instance: string, petitionId: string) {
    const api = this.client(instance);
    const bundle = await this.#context();
    const ch = await api.challenge(bundle.vtaDid);
    const signature = this.#sign(api, bundle, 'endorse', ch.domain, `${ch.nonce}:${petitionId}`);
    return api.endorsePetition(await this.accessToken(instance), petitionId, { nonce: ch.nonce, signature });
  }

  /** Decline a petition (a member of the Space) — it admits nobody, so it is not signed. */
  async declinePetition(instance: string, petitionId: string) {
    return this.client(instance).declinePetition(await this.accessToken(instance), petitionId);
  }

  /** Withdraw your own petition. */
  async withdrawPetition(instance: string, petitionId: string) {
    return this.client(instance).withdrawPetition(await this.accessToken(instance), petitionId);
  }

  /**
   * Copy the membership credentials this organization issued to the person
   * into their own VTA-layer store (verified there), including revocations.
   */
  /**
   * Sign what a ceremony is waiting for from this person: fetch the request,
   * sign it with the VTA (which recomputes the digest and picks the membership
   * credential itself), submit it, then keep verified copies of every
   * signature in the ceremony so they can be checked offline later.
   */
  async signRequest(instance: string, ceremonyId: string) {
    const api = this.client(instance);
    const token = await this.accessToken(instance);
    const req = await api.signingRequest(token, ceremonyId);
    // The signature names one of the person's membership credentials; make sure the VTA holds the current ones.
    await this.syncCredentials(instance);
    const vc = await this.#agent.signArtifact(CONTEXT_ID, {
      artifactId: req.artifactId,
      artifact: req.artifact,
      artifactType: req.artifactType,
      intent: req.intent,
      community: req.community,
      expectedDigest: req.signedDigest,
      taskContext: req.taskContext,
      credentialStatus: req.credentialStatus,
    });
    const ceremony = await api.submitSignature(token, ceremonyId, vc);
    await this.keepCeremonySignatures(instance, ceremony);
    return ceremony;
  }

  /**
   * Accept becoming an admin. If the organization asks for a connection with a current admin, the credential
   * that admin gave this person is shown to it. It is looked up on this phone, and only then.
   */
  async acceptAdminChange(instance: string, id: string) {
    const api = this.client(instance);
    const token = await this.accessToken(instance);
    let vrc: unknown;
    if ((await api.adminChange(token, id)).change.statement.rule.connection) {
      const admins = new Set((await api.orgAdmins(token)).admins.map((a) => a.did));
      vrc = (await this.#agent.listRelationships()).find((r) => r.received && admins.has(r.peerDid))?.received;
      if (!vrc) throw new Error('This organization asks a new admin to be connected with a current admin. Connect with one first, then accept.');
    }
    return this.signRequest(instance, (await api.acceptAdminChange(token, id, vrc)).ceremonyId);
  }

  /** This phone's chat engine for an organization: its chat key is the CoActOS context agreement key. */
  async chatEngine(instance: string, store: ChatStore): Promise<ChatEngine> {
    const api = this.client(instance);
    const [bundle, info] = await Promise.all([this.#context(), api.info()]);
    const { deviceId } = await api.chatMe(await this.accessToken(instance));
    return new ChatEngine({
      api, token: () => this.accessToken(instance), store, domain: info.domain,
      device: { id: deviceId, agreement: { secretKey: bundle.agreementKeyPair.secretKey, publicKey: bundle.agreementKeyPair.publicKey } },
    });
  }

  /** Sign the version of an agreement that is waiting for this person's signature. */
  async signAgreement(instance: string, agreementId: string) {
    const { ceremonyId } = await this.client(instance).requestAgreementSignature(await this.accessToken(instance), agreementId);
    return this.signRequest(instance, ceremonyId);
  }

  /** Keep verified copies of a ceremony's signatures in the VTA's own store. */
  async keepCeremonySignatures(instance: string, ceremony: CeremonyView): Promise<number> {
    const api = this.client(instance);
    let kept = 0;
    for (const s of ceremony.signers) {
      if (!s.vc) continue;
      const { rotationLog } = await api.didLog(await this.accessToken(instance), s.did);
      await this.#agent.keepSignature(s.vc as never, rotationLog);
      kept++;
    }
    return kept;
  }

  // ── peer relationships (plan Phase 11, divergence D17) ──────────────────

  /** Show a code for someone standing with you to scan. */
  async startInPersonConnection(instance: string) {
    return this.client(instance).createConnection(await this.accessToken(instance));
  }

  /** "We know each other", to a member you are not with: signs your side right away. */
  async connectWith(instance: string, did: string): Promise<ConnectionSession> {
    const { session } = await this.client(instance).createConnection(await this.accessToken(instance), did);
    return this.confirmConnection(instance, session.id);
  }

  /** You scanned someone's connection code. */
  async joinConnection(rawLink: string): Promise<{ instance: string; session: ConnectionSession }> {
    const link = parseCoactosLink(rawLink);
    if (link.kind !== 'connect') throw new Error('That is not a connection code.');
    const { session } = await this.client(link.instance).joinConnection(await this.accessToken(link.instance), link.token);
    return { instance: link.instance, session };
  }

  /** One connection step at a time on this phone (the VTA database takes one transaction at a time). */
  #connectionQueue: Promise<unknown> = Promise.resolve();
  #serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.#connectionQueue.then(fn, fn);
    this.#connectionQueue = run.catch(() => {});
    return run;
  }

  /** The person pressed "I know this person": sign this side of the handshake (the VTA's own key), then carry on. */
  confirmConnection(instance: string, sessionId: string): Promise<ConnectionSession> {
    return this.#serial(() => this.#confirmConnection(instance, sessionId));
  }

  async #confirmConnection(instance: string, sessionId: string): Promise<ConnectionSession> {
    const api = this.client(instance);
    const tok = await this.accessToken(instance);
    let { session: s } = await api.connection(tok, sessionId);
    if (s.status === 'completed') return s;
    if (s.status === 'expired') throw new Error('This connection attempt expired. Start again.');
    if (s.status === 'declined' || s.status === 'cancelled') throw new Error('This connection is closed.');
    if (!s.peer) throw new Error('Nobody has scanned your code yet.');
    const base = { instance: s.instance, session: s.id, nonce: s.nonce, method: s.method, to: s.peer.did };
    if (s.you === 'initiator' && !s.request) {
      const signed = await this.#agent.signRelationshipMessage({ ...base, type: 'coactos-relationship-request' });
      s = (await api.connectionStep(tok, s.id, 'request', signed)).session;
    } else if (s.you === 'responder' && s.request && !s.accept) {
      const signed = await this.#agent.signRelationshipMessage({
        ...base, type: 'coactos-relationship-accept', requestDigest: handshakeDigest(s.request.message as HandshakeMessage),
      });
      s = (await api.connectionStep(tok, s.id, 'accept', signed)).session;
    }
    return this.#syncConnection(instance, s.id);
  }

  /**
   * Move the ceremony along on this phone: once both have signed, mint this
   * person's VRC and hand it over; keep the other person's VRC when it arrives.
   */
  syncConnection(instance: string, sessionId: string): Promise<ConnectionSession> {
    return this.#serial(() => this.#syncConnection(instance, sessionId));
  }

  async #syncConnection(instance: string, sessionId: string): Promise<ConnectionSession> {
    const api = this.client(instance);
    const tok = await this.accessToken(instance);
    let { session: s } = await api.connection(tok, sessionId);
    if (!s.peer || !s.request || !s.accept) return s;
    const { rotationLog } = await api.didLog(tok, s.peer.did);
    const complete = () => this.#agent.completeRelationship({
      instance: s.instance, session: s.id, nonce: s.nonce, method: s.method,
      peer: { did: s.peer!.did, name: s.peer!.displayName, rotationLog },
      request: s.request as never, accept: s.accept as never,
    });
    if (!s.youUploaded) {
      const vc = await complete();
      s = (await api.uploadConnectionVrc(tok, s.id, vc)).session;
    }
    if (s.peerVrc && !s.youReceived) {
      await complete(); // idempotent: makes sure this phone recorded the relationship first
      await this.#agent.keepPeerVrc(s.peerVrc as never, rotationLog);
      s = (await api.connectionReceived(tok, s.id)).session;
    }
    return s;
  }

  /** The people this person has confirmed they know (from the wallet on this phone). */
  relationships() {
    return this.#agent.listRelationships();
  }

  async syncCredentials(instance: string): Promise<{ held: number; revoked: number }> {
    const api = this.client(instance);
    const { credentials } = await api.myCredentials(await this.accessToken(instance));
    let revoked = 0;
    for (const c of credentials) {
      await this.#agent.saveMembershipCredential(c.vc as never, c.revoked ? 'revoked' : 'issued');
      if (c.revoked) revoked++;
    }
    return { held: credentials.length - revoked, revoked };
  }

  forgetTokens(): void {
    this.#tokens.clear();
  }
}

function linkKeys(session: { publicKey: string; chatAgreementKey: string | null }) {
  return {
    authKey: new Uint8Array(Buffer.from(session.publicKey, 'base64')),
    chatKey: session.chatAgreementKey ? new Uint8Array(Buffer.from(session.chatAgreementKey, 'base64')) : null,
  };
}
