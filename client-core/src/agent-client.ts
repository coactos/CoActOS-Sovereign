/**
 * What the program that runs an AI agent uses. The agent has its own VTA, whose keys stay
 * with that program; here it asks to join with a sponsor, signs in at the agent door, and
 * answers the roles it is offered.
 */
import { agentCode, primitives, type AgentKeys, type AppContextBundle } from '@coactos/vta-core';
import type { AgentSelf, AgentUse } from './agents.js';
import { encodeLog } from './coactos-client.js';
import { InstanceClient } from './instance-client.js';
import { CONTEXT_ID, challengeIsFrom, parseCoactosLink, signedStatement } from './protocol.js';

/** Renew the token this long before it expires. */
const TOKEN_MARGIN_MS = 60_000;

export type McpMessage = { jsonrpc?: string; id?: string | number | null; method?: string; params?: any; result?: any; error?: any };

/** The headers the protocol wants beside a message: what the message itself says, so that the two agree. */
export function mcpHeaders(message: McpMessage, version?: string): Record<string, string> {
  const own = message.params?._meta?.['io.modelcontextprotocol/protocolVersion'];
  const plain = (v: string) => (/^[\x21-\x7e]([\x20-\x7e]*[\x21-\x7e])?$/.test(v) ? v : `=?base64?${Buffer.from(v, 'utf8').toString('base64')}?=`);
  const edition = typeof own === 'string' ? own : version;
  return {
    'content-type': 'application/json', accept: 'application/json, text/event-stream',
    ...(edition ? { 'mcp-protocol-version': edition } : {}),
    ...(typeof message.method === 'string' ? { 'mcp-method': plain(message.method) } : {}),
    ...(typeof message.params?.name === 'string' ? { 'mcp-name': plain(message.params.name) } : {}),
  };
}

export class AgentClient {
  readonly #host: AgentKeys;
  readonly #fetch: typeof fetch | undefined;
  #bundle: AppContextBundle | null = null;
  readonly #tokens = new Map<string, { accessToken: string; expiresAt: number }>();

  constructor(host: AgentKeys, opts: { fetch?: typeof fetch } = {}) {
    this.#host = host;
    this.#fetch = opts.fetch;
  }

  /** The code its sponsor sees on their phone. */
  async code(): Promise<string> {
    return agentCode((await this.#context()).vtaDid);
  }

  async did(): Promise<string> {
    return (await this.#context()).vtaDid;
  }

  /** Its identity's public history, which goes with the DID. */
  async log(): Promise<string[]> {
    await this.#context();
    return encodeLog(await this.#host.rotationLog());
  }

  /**
   * Ask to join with a member's link (coactos://agent?…). That member then has to sign on their phone.
   * `keyLabel`: for an agent whose keys come from its sponsor's own (see vta-core's `agentSeed`), what they were made with.
   */
  async connect(rawLink: string, name: string, about = '', keyLabel?: string): Promise<{ instance: string; orgName: string; sponsor: string; code: string }> {
    const link = parseCoactosLink(rawLink);
    if (link.kind !== 'agent') throw new Error('That is not a link for an AI agent.');
    const api = this.#api(link.instance);
    await api.agentLink(link.token); // says so before anything is signed when the link is no longer valid
    const bundle = await this.#context();
    const { nonce, signature } = await this.#prove(api, 'agent-connect');
    const out = await api.agentConnect({
      token: link.token, name, about, did: bundle.vtaDid, rotationLog: encodeLog(await this.#host.rotationLog()), delegation: bundle.delegation, nonce, signature,
      ...(keyLabel ? { keyLabel } : {}),
    });
    return { instance: api.baseUrl, orgName: out.orgName, sponsor: out.sponsor, code: agentCode(bundle.vtaDid) };
  }

  /** `fresh`: sign in again even if the last sign-in still works, for a token that is handed on. */
  async accessToken(instance: string, fresh = false): Promise<string> {
    const api = this.#api(instance);
    const cached = this.#tokens.get(api.baseUrl);
    if (!fresh && cached && cached.expiresAt - TOKEN_MARGIN_MS > Date.now()) return cached.accessToken;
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

  /** Tell its sponsor how much AI it has used this month, and whether it had to stop. */
  async reportUse(instance: string, use: AgentUse): Promise<void> {
    await this.#api(instance).agentReportUse(await this.accessToken(instance), use);
  }

  async declineRole(instance: string, assignmentId: string): Promise<AgentSelf> {
    return this.#api(instance).agentDeclineRole(await this.accessToken(instance), assignmentId);
  }

  /**
   * Pass one Model Context Protocol message on to the agent door and return its answer, if it
   * has one. This signs in as the agent, so the program that sends the message never holds a key.
   * `version`: the edition agreed on in `initialize`, for clients that begin with it.
   */
  async mcp(instance: string, message: McpMessage, version?: string): Promise<McpMessage | null> {
    const api = this.#api(instance);
    const send = async () => (this.#fetch ?? fetch)(`${api.baseUrl}/api/v1/agent/mcp`, {
      method: 'POST', headers: { ...mcpHeaders(message, version), authorization: `Bearer ${await this.accessToken(instance)}` }, body: JSON.stringify(message),
    });
    const failed = (text: string): McpMessage | null => (message.id === undefined ? null : { jsonrpc: '2.0', id: message.id, error: { code: -32603, message: text } });
    try {
      let res = await send();
      if (res.status === 401) { // the sign-in ran out, or the server's key changed
        this.#tokens.delete(api.baseUrl);
        res = await send();
      }
      if (res.status === 202) return null;
      const answer = await res.json().catch(() => null) as McpMessage | null;
      return answer?.jsonrpc === '2.0' ? answer : failed(typeof answer?.error === 'string' ? answer.error : `The organization’s server answered ${res.status}.`);
    } catch (err) {
      return failed((err as Error).message);
    }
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
