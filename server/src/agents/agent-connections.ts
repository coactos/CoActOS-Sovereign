/**
 * AI tools (Claude, ChatGPT, Claude Code, …) that work as an agent, connected by its sponsor.
 *
 *   tool    → asks the agent door, is told where to sign in, and registers itself
 *   browser → GET /oauth/authorize: a page that says who asks and asks for a code
 *   sponsor → gets the code in the app, for one agent, and types it there
 *   tool    → POST /oauth/token: a short access token, and a refresh token that changes at each use
 *
 * This is OAuth 2.1 with PKCE, as the Model Context Protocol asks of a server. The code comes
 * from the app and is typed on this server's page, never the other way round, so nobody can
 * send a member a code to approve. A connection is good at the agent door only, and only while
 * the same person answers for the agent. Pausing the agent stops its tools at once.
 *
 * Tokens and client ids are checked by their seal (an HMAC), so none of them is stored.
 */
import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { TOOLS_PER_AGENT, type AgentConnectCode, type AgentToolConnection } from '@coactos/client-core/agents';
import type { Db } from '../db/sqlite.js';
import { IdentityError } from '../identity/member-identity.js';
import type { AuthedMember } from '../identity/member-service.js';
import { AGENT_SQL } from './agent-standing.js';

export const SCOPE = 'agent';
const CODE_MINUTES = 10;
const GRANT_MS = 2 * 60_000;
const ACCESS_S = 60 * 60;
/** A tool whose answer got lost may ask once more with the refresh token it had. */
const RETRY_MS = 60_000;
/** A connection nobody has used for this long ends. */
const IDLE_MS = 90 * 86_400_000;
const LETTERS = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'; // none that look alike
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);
/** Programs on a computer that take the answer under a name of their own. Any other needs a dot in it, as RFC 8252 asks. */
const APP_SCHEMES = new Set(['cursor', 'vscode', 'vscode-insiders', 'vscodium', 'windsurf', 'zed', 'claude', 'goose', 'warp', 'raycast']);

const sha256 = (s: string) => createHash('sha256').update(s).digest('base64url');
type Row = Record<string, any>;

/** An answer in the words of RFC 6749. */
export class OAuthError extends Error {
  readonly code: string;
  readonly status: number;
  constructor(code: string, message: string, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

export interface ToolClient { id: string; name: string; redirectUris: string[] }
export interface ToolRequest { client: ToolClient; redirectUri: string; state: string | null; challenge: string }
export interface ToolSession { id: string; agentId: string; sponsor: string; redirectUri: string }

/** Where an answer goes, as a person would say it. `site`: null for a program on their own computer. */
export function destination(redirectUri: string): { where: string; site: string | null } {
  const u = new URL(redirectUri);
  if (u.protocol === 'https:') return { where: u.host, site: u.host };
  return { where: u.protocol === 'http:' ? 'a program on a computer' : `the app “${u.protocol.slice(0, -1)}” on a computer`, site: null };
}

function redirectAllowed(raw: unknown): raw is string {
  if (typeof raw !== 'string' || raw.length > 500 || !URL.canParse(raw)) return false;
  const u = new URL(raw);
  if (u.hash || u.username || u.password) return false;
  if (u.protocol === 'https:') return true;
  if (u.protocol === 'http:') return LOOPBACK.has(u.hostname);
  const scheme = u.protocol.slice(0, -1);
  return APP_SCHEMES.has(scheme) || /^[a-z][a-z0-9-]*(\.[a-z0-9-]+)+$/.test(scheme);
}

/** The same address, or the same one on this computer with another port, which such programs choose anew each time. */
function sameRedirect(registered: string, asked: string): boolean {
  if (registered === asked) return true;
  const [a, b] = [new URL(registered), new URL(asked)];
  if (a.protocol !== 'http:' || !LOOPBACK.has(a.hostname)) return false;
  a.port = '';
  b.port = '';
  return a.href === b.href;
}

export class AgentConnections {
  readonly #db: Db;
  readonly #secret: string;
  /** This server's address: also the name it signs its answers with (`iss`). */
  readonly issuer: string;
  /** What a person adds in their AI tool. */
  readonly address: string;

  constructor(deps: { db: Db; publicUrl: string; sessionSecret: string }) {
    this.#db = deps.db;
    this.#secret = deps.sessionSecret;
    this.issuer = deps.publicUrl.replace(/\/+$/, '');
    this.address = `${this.issuer}/mcp`;
  }

  // ── what a tool reads first ─────────────────────────────────────────────

  resourceMetadata(name: string) {
    return { resource: this.address, authorization_servers: [this.issuer], scopes_supported: [SCOPE], bearer_methods_supported: ['header'], resource_name: name };
  }

  serverMetadata() {
    return {
      issuer: this.issuer, authorization_endpoint: `${this.issuer}/oauth/authorize`, token_endpoint: `${this.issuer}/oauth/token`,
      registration_endpoint: `${this.issuer}/oauth/register`, scopes_supported: [SCOPE], response_types_supported: ['code'], response_modes_supported: ['query'],
      grant_types_supported: ['authorization_code', 'refresh_token'], token_endpoint_auth_methods_supported: ['none'],
      code_challenge_methods_supported: ['S256'], authorization_response_iss_parameter_supported: true,
    };
  }

  /** What the agent door says to a tool that is not signed in. */
  challenge(expired: boolean): string {
    return `Bearer resource_metadata="${this.issuer}/.well-known/oauth-protected-resource/mcp", scope="${SCOPE}"${expired ? ', error="invalid_token"' : ''}`;
  }

  /** A tool says what it is called and where answers go. That is sealed into its id, so nothing is kept of tools that never sign in. */
  register(body: unknown) {
    const b = (typeof body === 'object' && body !== null ? body : {}) as Row;
    const uris = b.redirect_uris;
    if (!Array.isArray(uris) || !uris.length || uris.length > 10 || !uris.every(redirectAllowed)) {
      throw new OAuthError('invalid_redirect_uri', 'redirect_uris must be 1 to 10 https addresses, addresses on this computer (localhost), or an app’s own scheme.');
    }
    const name = (typeof b.client_name === 'string' ? b.client_name : '').replace(/[\p{C}\s]+/gu, ' ').trim().slice(0, 60) || 'An AI tool';
    const body64 = Buffer.from(JSON.stringify([name, uris])).toString('base64url');
    if (body64.length > 3000) throw new OAuthError('invalid_client_metadata', 'The redirect_uris are too long.');
    return {
      client_id: `${body64}.${this.#seal('client', body64)}`, client_id_issued_at: Math.floor(Date.now() / 1000), client_name: name, redirect_uris: uris as string[],
      grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none', scope: SCOPE,
    };
  }

  // ── the page ────────────────────────────────────────────────────────────

  /**
   * Check what a tool asks for. Whatever is wrong is said on the page and never sent on:
   * anyone can register an address, and this server should not forward people to it unasked.
   */
  request(q: Row): ToolRequest {
    const client = this.#client(q.client_id);
    if (!client) throw new IdentityError('This AI tool is not known here. Remove the connection in the tool, then add it again.');
    if (!redirectAllowed(q.redirect_uri) || !client.redirectUris.some((u) => sameRedirect(u, q.redirect_uri))) throw new IdentityError('This AI tool asked for the answer to go to an address it did not name before, so it was stopped.');
    if (q.response_type !== 'code' || q.code_challenge_method !== 'S256' || typeof q.code_challenge !== 'string' || !/^[\w-]{43}$/.test(q.code_challenge)) {
      throw new IdentityError('This AI tool does not sign in the way this server needs (a code with PKCE, S256).');
    }
    if (q.resource !== undefined && !this.#isHere(q.resource)) throw new IdentityError(`This AI tool asked for another address. The one to add is ${this.address}`);
    if (q.state !== undefined && (typeof q.state !== 'string' || q.state.length > 2000)) throw new IdentityError('This AI tool sent something this server does not understand.');
    return { client, redirectUri: q.redirect_uri, state: q.state ?? null, challenge: q.code_challenge };
  }

  /** The address to send the browser back to. */
  answer(r: ToolRequest, params: Record<string, string>): string {
    const u = new URL(r.redirectUri);
    for (const [k, v] of Object.entries({ ...params, ...(r.state === null ? {} : { state: r.state }), iss: this.issuer })) u.searchParams.set(k, v);
    return u.href;
  }

  /** The sponsor typed their code: this tool may now fetch its sign-in, once and soon. */
  async grant(r: ToolRequest, typed: unknown): Promise<{ to: string; agentId: string }> {
    const code = String(typed ?? '').toUpperCase().replace(/[^0-9A-Z]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');
    const c = code.length === 8 && (await this.#db.query('SELECT identity_uuid, sponsor FROM app.agent_connect_codes WHERE code_hash = $1 AND expires_at > now()', [sha256(code)])).rows[0];
    if (!c) throw new IdentityError('That code is not right, or it has expired. Get a new one in the app.');
    const agent = await this.#agent(c.identity_uuid);
    this.#requireConnectable(agent, c.sponsor);
    if ((await this.#open(c.identity_uuid)).length >= TOOLS_PER_AGENT) throw new IdentityError(`${agent!.name} is connected to ${TOOLS_PER_AGENT} AI tools already. Disconnect one in the app first.`);
    const taken = await this.#db.query('DELETE FROM app.agent_connect_codes WHERE code_hash = $1', [sha256(code)]);
    if (!taken.rowCount) throw new IdentityError('That code was used just now. Get a new one in the app.');
    const grant = randomBytes(32).toString('base64url');
    await this.#db.query(
      `INSERT INTO app.agent_connections (id, identity_uuid, sponsor, client_hash, client_name, client_where, redirect_uri, challenge, grant_hash, grant_until)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [randomBytes(12).toString('base64url'), c.identity_uuid, c.sponsor, sha256(r.client.id), r.client.name, destination(r.redirectUri).where, r.redirectUri, r.challenge, sha256(grant), new Date(Date.now() + GRANT_MS)],
    );
    return { to: this.answer(r, { code: grant }), agentId: c.identity_uuid };
  }

  // ── tokens ──────────────────────────────────────────────────────────────

  async token(body: Row) {
    if (body.resource !== undefined && !this.#isHere(body.resource)) throw new OAuthError('invalid_target', 'That is not an address of this server.');
    if (body.grant_type === 'authorization_code') return this.#first(body);
    if (body.grant_type === 'refresh_token') return this.#next(body);
    throw new OAuthError('unsupported_grant_type', 'Use authorization_code or refresh_token.');
  }

  async #first(b: Row) {
    const bad = (why: string) => new OAuthError('invalid_grant', why);
    const c = (await this.#db.query('SELECT * FROM app.agent_connections WHERE grant_hash = $1', [sha256(String(b.code ?? ''))])).rows[0];
    if (!c || c.closed_at || c.client_hash !== sha256(String(b.client_id ?? ''))) throw bad('This sign-in is not valid.');
    if (c.opened_at) {
      // The same code twice: one of the two is not the tool it was meant for.
      await this.#close(c.id, 'its sign-in was used twice');
      throw bad('This sign-in was already used.');
    }
    if (new Date(c.grant_until).getTime() <= Date.now()) throw bad('This sign-in has expired.');
    if (b.redirect_uri !== c.redirect_uri) throw bad('redirect_uri is not the one that was asked for.');
    if (typeof b.code_verifier !== 'string' || !/^[\w.~-]{43,128}$/.test(b.code_verifier) || sha256(b.code_verifier) !== c.challenge) throw bad('code_verifier does not match.');
    this.#requireStanding(await this.#agent(c.identity_uuid), c.sponsor);
    const opened = await this.#db.query('UPDATE app.agent_connections SET opened_at = now(), refreshed_at = now() WHERE id = $1 AND opened_at IS NULL', [c.id]);
    if (!opened.rowCount) throw bad('This sign-in was already used.');
    return this.#tokens(c.id, 0);
  }

  async #next(b: Row) {
    const bad = () => new OAuthError('invalid_grant', 'This connection has ended. Connect the tool again.');
    const [id, n] = this.#unseal('refresh', 'cor_', b.refresh_token) ?? [];
    const c = id && (await this.#db.query('SELECT * FROM app.agent_connections WHERE id = $1 AND closed_at IS NULL AND opened_at IS NOT NULL', [id])).rows[0];
    if (!c || (b.client_id !== undefined && c.client_hash !== sha256(String(b.client_id)))) throw bad();
    const since = Date.now() - new Date(c.refreshed_at).getTime();
    if (since > IDLE_MS) {
      await this.#close(c.id, 'it was not used for a long time');
      throw bad();
    }
    this.#requireStanding(await this.#agent(c.identity_uuid), c.sponsor);
    if (n === c.refresh_n - 1 && since <= RETRY_MS) return this.#tokens(c.id, c.refresh_n);
    const moved = n === c.refresh_n && (await this.#db.query('UPDATE app.agent_connections SET refresh_n = refresh_n + 1, refreshed_at = now() WHERE id = $1 AND refresh_n = $2', [c.id, n])).rowCount;
    if (moved) return this.#tokens(c.id, c.refresh_n + 1);
    if (n === c.refresh_n) return this.#tokens(c.id, c.refresh_n + 1); // the same tool asked twice at once
    await this.#close(c.id, 'an old sign-in was used again');
    throw bad();
  }

  /** The connection an access token belongs to, or null. */
  async session(authorization: string | undefined): Promise<ToolSession | null> {
    const [id, exp] = this.#unseal('access', 'coa_', authorization?.replace(/^Bearer +/i, '')) ?? [];
    if (!id || exp! <= Date.now() / 1000) return null;
    const c = (await this.#db.query('SELECT id, identity_uuid, sponsor, redirect_uri, last_used_at FROM app.agent_connections WHERE id = $1 AND closed_at IS NULL', [id])).rows[0];
    if (!c) return null;
    if (!c.last_used_at || Date.now() - new Date(c.last_used_at).getTime() > 60_000) await this.#db.query('UPDATE app.agent_connections SET last_used_at = now() WHERE id = $1', [id]);
    return { id, agentId: c.identity_uuid, sponsor: c.sponsor, redirectUri: c.redirect_uri };
  }

  // ── for the app ─────────────────────────────────────────────────────────

  async createCode(m: AuthedMember, agentId: string): Promise<AgentConnectCode<Date>> {
    this.#requireConnectable(await this.#agent(agentId), m.identityUuid);
    const code = Array.from({ length: 8 }, () => LETTERS[randomInt(LETTERS.length)]).join('');
    const expiresAt = new Date(Date.now() + CODE_MINUTES * 60_000);
    await this.#db.query('DELETE FROM app.agent_connections WHERE opened_at IS NULL AND grant_until < now()');
    await this.#db.query(
      `INSERT INTO app.agent_connect_codes (identity_uuid, sponsor, code_hash, expires_at) VALUES ($1, $2, $3, $4)
       ON CONFLICT (identity_uuid) DO UPDATE SET sponsor = EXCLUDED.sponsor, code_hash = EXCLUDED.code_hash, expires_at = EXCLUDED.expires_at`,
      [agentId, m.identityUuid, sha256(code), expiresAt],
    );
    return { address: this.address, code: `${code.slice(0, 4)}-${code.slice(4)}`, expiresAt };
  }

  async list(agentId: string): Promise<AgentToolConnection<Date>[]> {
    return (await this.#open(agentId)).map((c) => ({ id: c.id, name: c.client_name, where: c.client_where, since: c.opened_at, lastUsedAt: c.last_used_at ?? null }));
  }

  async disconnect(agentId: string, id: string, by: string): Promise<void> {
    if (!(await this.#open(agentId)).some((c) => c.id === id)) throw new IdentityError('This AI tool is not connected.', 404);
    await this.#close(id, `${by} disconnected it`);
  }

  /** Its sponsor stopped, or the agent ended: every tool goes, and so does a code not used yet. */
  async disconnectAll(agentId: string, why: string): Promise<void> {
    await this.#db.query('DELETE FROM app.agent_connect_codes WHERE identity_uuid = $1', [agentId]);
    await this.#db.query('UPDATE app.agent_connections SET closed_at = now(), close_reason = $2 WHERE identity_uuid = $1 AND closed_at IS NULL', [agentId, why]);
  }

  // ── helpers ─────────────────────────────────────────────────────────────

  async #agent(id: string): Promise<Row | undefined> {
    const r = (await this.#db.query(`${AGENT_SQL} WHERE g.identity_uuid = $1`, [id])).rows[0];
    return r && { ...r, hosted: Boolean((await this.#db.query('SELECT 1 FROM app.agent_hosting WHERE identity_uuid = $1', [id])).rowCount) };
  }

  #requireConnectable(agent: Row | undefined, sponsor: string): void {
    if (agent?.status !== 'admitted' || agent.sponsor !== sponsor) throw new IdentityError('Only the person who answers for an agent can connect it to an AI tool.', 403);
    if (agent.hosted) throw new IdentityError('This agent runs on your organization’s agent service, so there is nothing to connect.', 409);
  }

  /** A paused agent keeps its connections and is refused at the door. One that ended, or that someone else answers for now, does not. */
  #requireStanding(agent: Row | undefined, sponsor: string): void {
    if (agent?.status !== 'admitted' || (agent.sponsor && agent.sponsor !== sponsor)) throw new OAuthError('invalid_grant', 'This connection has ended. Connect the tool again.');
  }

  async #open(agentId: string): Promise<Row[]> {
    return (await this.#db.query('SELECT * FROM app.agent_connections WHERE identity_uuid = $1 AND opened_at IS NOT NULL AND closed_at IS NULL ORDER BY opened_at DESC, rowid DESC', [agentId])).rows;
  }

  async #close(id: string, why: string): Promise<void> {
    await this.#db.query('UPDATE app.agent_connections SET closed_at = now(), close_reason = $2 WHERE id = $1 AND closed_at IS NULL', [id, why]);
  }

  #isHere(resource: unknown): boolean {
    return typeof resource === 'string' && [this.address, this.issuer].includes(resource.replace(/\/+$/, ''));
  }

  #client(id: unknown): ToolClient | null {
    if (typeof id !== 'string' || id.length > 4000) return null;
    const [body, seal] = id.split('.');
    if (!seal || !this.#sealed('client', body, seal)) return null;
    const [name, redirectUris] = JSON.parse(Buffer.from(body, 'base64url').toString()) as [string, string[]];
    return { id, name, redirectUris };
  }

  #tokens(id: string, n: number) {
    const exp = Math.floor(Date.now() / 1000) + ACCESS_S;
    return {
      access_token: `coa_${id}.${exp}.${this.#seal('access', `${id}.${exp}`)}`, token_type: 'Bearer', expires_in: ACCESS_S,
      refresh_token: `cor_${id}.${n}.${this.#seal('refresh', `${id}.${n}`)}`, scope: SCOPE,
    };
  }

  #unseal(what: 'access' | 'refresh', prefix: string, token: unknown): [string, number] | null {
    if (typeof token !== 'string' || token.length > 200 || !token.startsWith(prefix)) return null;
    const m = /^([\w-]+)\.(\d{1,12})\.([\w-]+)$/.exec(token.slice(prefix.length));
    return m && this.#sealed(what, `${m[1]}.${m[2]}`, m[3]) ? [m[1], Number(m[2])] : null;
  }

  /** Each use has a key of its own, so that one kind of token never passes for another. */
  #seal(what: 'client' | 'access' | 'refresh', text: string): string {
    const key = createHmac('sha256', this.#secret).update(`coactos-agent-tool/v1/${what}`).digest();
    return createHmac('sha256', key).update(text).digest('base64url');
  }

  #sealed(what: 'client' | 'access' | 'refresh', text: string, seal: string): boolean {
    const [a, b] = [Buffer.from(this.#seal(what, text)), Buffer.from(seal)];
    return a.length === b.length && timingSafeEqual(a, b);
  }
}
