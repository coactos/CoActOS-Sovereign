/**
 * The CoActOS app context: joins organizations and signs in to their
 * instances using keys provisioned from the person's VTA (via an AgentHost).
 * It never sees the VTA's root key.
 */
import {
  decodeRotationLogEntry,
  encodeRotationLogEntry,
  primitives,
  type AgentHost,
  type AppContextBundle,
  type RotationLogEntry,
} from '@coactos/vta-core';
import { CONTEXT_ID, linkFingerprint, linkNonce, parseCoactosLink, signedStatement, type SignedPurpose } from './protocol.js';
import { InstanceClient, type CeremonyView, type IdentityPresentation } from './instance-client.js';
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

  #sign(bundle: AppContextBundle, purpose: SignedPurpose, domain: string, nonce: string): string {
    const statement = signedStatement(purpose, domain, nonce, bundle.vtaDid);
    return b64(primitives.signEd25519(new TextEncoder().encode(statement), bundle.signingKeyPair.secretKey));
  }

  /** Act on a scanned/pasted coactos:// link: set up an organization or join one. */
  async useLink(rawLink: string, displayName: string): Promise<JoinedInstance> {
    const link = parseCoactosLink(rawLink);
    return link.kind === 'setup'
      ? this.setupOrganization(link.instance, link.token, displayName)
      : this.join(link.instance, link.token, displayName);
  }

  async setupOrganization(instance: string, token: string, displayName: string): Promise<JoinedInstance> {
    const api = this.client(instance);
    const challenge = await api.setupChallenge(token);
    const p = await this.#presentation();
    const out = await api.setupEnroll({
      token, name: displayName, did: p.did, rotationLog: p.rotationLog, delegation: p.delegation,
      signature: this.#sign(p.bundle, 'setup', challenge.domain, challenge.nonce),
    });
    return { instance: api.baseUrl, orgName: out.orgName, role: 'founding_admin' };
  }

  async join(instance: string, token: string, displayName: string): Promise<JoinedInstance> {
    const api = this.client(instance);
    const p = await this.#presentation();
    const challenge = await api.challenge(p.did);
    const out = await api.join({
      token, name: displayName, did: p.did, rotationLog: p.rotationLog, delegation: p.delegation,
      nonce: challenge.nonce, signature: this.#sign(p.bundle, 'join', challenge.domain, challenge.nonce),
    });
    return { instance: api.baseUrl, orgName: out.orgName, role: 'member' };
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
      signature: this.#sign(bundle, 'login', challenge.domain, challenge.nonce),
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

  async approveLink(instance: string, sessionId: string): Promise<{ deviceId: string; label: string; expiresAt: string }> {
    const api = this.client(instance);
    const session = await api.linkSession(sessionId);
    if (session.status !== 'pending') throw new Error(session.status === 'expired' ? 'This link request expired.' : 'This browser is already linked.');
    const bundle = await this.#context();
    const info = await api.info();
    const keys = linkKeys(session);
    // The approval covers the browser's sign-in key and chat key (full hash), computed here, not taken from the server.
    const nonce = linkNonce(primitives.sha256, sessionId, keys.authKey, keys.chatKey);
    const signature = this.#sign(bundle, 'link', info.domain, nonce);
    return api.approveLink(await this.accessToken(instance), sessionId, signature);
  }

  /**
   * Make a team/project formal (a VTC under the organization), signing the
   * founding statement with this device's CoActOS key. Phone only.
   */
  async formalizeGroup(instance: string, circleId: string) {
    const api = this.client(instance);
    const bundle = await this.#context();
    const ch = await api.challenge(bundle.vtaDid);
    const signature = this.#sign(bundle, 'formalize', ch.domain, `${ch.nonce}:${circleId}`);
    return api.formalizeCircle(await this.accessToken(instance), circleId, { nonce: ch.nonce, signature });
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
      const { rotationLog } = await api.didLog(s.did);
      await this.#agent.keepSignature(s.vc as never, rotationLog);
      kept++;
    }
    return kept;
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
