/**
 * What the program that runs an AI agent uses. The agent has its own VTA, whose keys stay
 * with that program; here it asks to join with a sponsor, signs in at the agent door, and
 * answers the roles it is offered.
 */
import { agentCode, primitives, type AgentHost, type AppContextBundle } from '@coactos/vta-core';
import type { AgentSelf } from './agents.js';
import { encodeLog } from './coactos-client.js';
import { InstanceClient } from './instance-client.js';
import { CONTEXT_ID, challengeIsFrom, parseCoactosLink, signedStatement } from './protocol.js';

/** Renew the token this long before it expires. */
const TOKEN_MARGIN_MS = 60_000;

export class AgentClient {
  readonly #host: AgentHost;
  readonly #fetch: typeof fetch | undefined;
  #bundle: AppContextBundle | null = null;
  readonly #tokens = new Map<string, { accessToken: string; expiresAt: number }>();

  constructor(host: AgentHost, opts: { fetch?: typeof fetch } = {}) {
    this.#host = host;
    this.#fetch = opts.fetch;
  }

  /** The code its sponsor sees on their phone. */
  async code(): Promise<string> {
    return agentCode((await this.#context()).vtaDid);
  }

  /** Ask to join with a member's link (coactos://agent?…). That member then has to sign on their phone. */
  async connect(rawLink: string, name: string, about = ''): Promise<{ instance: string; orgName: string; sponsor: string; code: string }> {
    const link = parseCoactosLink(rawLink);
    if (link.kind !== 'agent') throw new Error('That is not a link for an AI agent.');
    const api = this.#api(link.instance);
    await api.agentLink(link.token); // says so before anything is signed when the link is no longer valid
    const bundle = await this.#context();
    const { nonce, signature } = await this.#prove(api, 'agent-connect');
    const out = await api.agentConnect({
      token: link.token, name, about, did: bundle.vtaDid, rotationLog: encodeLog(await this.#host.rotationLog()), delegation: bundle.delegation, nonce, signature,
    });
    return { instance: api.baseUrl, orgName: out.orgName, sponsor: out.sponsor, code: agentCode(bundle.vtaDid) };
  }

  async accessToken(instance: string): Promise<string> {
    const api = this.#api(instance);
    const cached = this.#tokens.get(api.baseUrl);
    if (cached && cached.expiresAt - TOKEN_MARGIN_MS > Date.now()) return cached.accessToken;
    const bundle = await this.#context();
    const { nonce, signature } = await this.#prove(api, 'agent-login');
    const res = await api.agentLogin({ did: bundle.vtaDid, nonce, signature, delegation: bundle.delegation });
    this.#tokens.set(api.baseUrl, { accessToken: res.accessToken, expiresAt: Date.parse(res.expiresAt) });
    return res.accessToken;
  }

  /** Who it is in the organization, who answers for it, and the roles it holds or is offered. */
  async me(instance: string): Promise<AgentSelf> {
    return this.#api(instance).agentMe(await this.accessToken(instance));
  }

  /** Accept a role: signed with the agent's own identity, under its membership. */
  async acceptRole(instance: string, ceremonyId: string): Promise<AgentSelf> {
    const api = this.#api(instance);
    const token = await this.accessToken(instance);
    const req = await api.agentSigningRequest(token, ceremonyId);
    if (req.artifactType !== 'role-assignment' || req.intent !== 'accept') throw new Error('An agent signs only its own acceptance of a role.');
    for (const c of (await api.agentCredentials(token)).credentials) await this.#host.saveMembershipCredential(c.vc as never, c.revoked ? 'revoked' : 'issued');
    const vc = await this.#host.signArtifact(CONTEXT_ID, {
      artifactId: req.artifactId, artifact: req.artifact, artifactType: req.artifactType, intent: req.intent, community: req.community,
      expectedDigest: req.signedDigest, taskContext: req.taskContext, credentialStatus: req.credentialStatus,
    });
    return api.agentSubmitSignature(token, ceremonyId, vc);
  }

  async declineRole(instance: string, assignmentId: string): Promise<AgentSelf> {
    return this.#api(instance).agentDeclineRole(await this.accessToken(instance), assignmentId);
  }

  #api(instance: string): InstanceClient {
    return new InstanceClient(instance, this.#fetch);
  }

  async #context(): Promise<AppContextBundle> {
    return this.#bundle ??= await this.#host.provisionContext(CONTEXT_ID);
  }

  async #prove(api: InstanceClient, purpose: 'agent-connect' | 'agent-login') {
    const bundle = await this.#context();
    const { nonce, domain } = await api.challenge(bundle.vtaDid);
    if (!challengeIsFrom(api.baseUrl, domain)) throw new Error(`${new URL(api.baseUrl).host} answers for another address, ${domain}, so nothing was signed.`);
    const statement = signedStatement(purpose, domain, nonce, bundle.vtaDid);
    return { nonce, signature: Buffer.from(primitives.signEd25519(new TextEncoder().encode(statement), bundle.signingKeyPair.secretKey)).toString('base64') };
  }
}
