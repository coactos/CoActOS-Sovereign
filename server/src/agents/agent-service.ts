/**
 * AI agents as members.
 *
 *   member  → POST /org/agents/links          → coactos://agent?… for the program that runs the agent
 *   program → POST /agent/connect             → proves the agent's own VTA; its sponsor is asked to sign
 *   phone   → signs the sponsor credential    → the agent becomes a member, marked as an AI agent
 *   program → challenge / POST /agent/login   → a token that works only under /agent
 *
 * The program can be the sponsor's own phone, for an agent that works through an AI tool such
 * as Claude or ChatGPT: the tool then signs in by itself (agent-connections.ts).
 *
 * An agent may act only while a member answers for it: their signed credential is in
 * force, not expired, and nobody has paused the agent. That is asked on every call.
 * The sponsor or an organization admin can pause or end it at any time.
 */
import { createHash, randomBytes } from 'node:crypto';
import {
  AGENT_SPONSORSHIP, SPONSOR_INTENT, SPONSORSHIP_DAYS, agentCode, buildSponsorStatement, primitives, verifySponsorCredential, type SponsorStatement,
} from '@coactos/vta-core';
import { AGENTS_PER_SPONSOR, type AgentConnectCode, type AgentSelf, type AgentUse, type AgentView } from '@coactos/client-core/agents';
import { buildCoactosLink, signedStatement } from '@coactos/client-core/protocol';
import type { Db } from '../db/sqlite.js';
import type { TrustDb } from '../trust/trust-db.js';
import type { MembershipRegistry } from '../trust/membership-registry.js';
import {
  IdentityError, identityUuidOf, registerIdentity, signatureVerifies, storedLog, verifyContextSignature, verifyPresentation,
} from '../identity/member-identity.js';
import { cleanName, type AuthedMember, type MemberService } from '../identity/member-service.js';
import { issueAccessToken, verifyAccessToken } from '../identity/tokens.js';
import type { CircleService } from '../circles/circle-service.js';
import { openCircleSql } from '../circles/circle-access.js';
import type { GovernanceService } from '../governance/governance-service.js';
import type { NotificationService } from '../notifications/notification-service.js';
import type { RoleService } from '../roles/role-service.js';
import type { SignatureService } from '../signatures/signature-service.js';
import { AGENT_SQL, agentState } from './agent-standing.js';
import { hireOf, hostingOf } from './agent-hosting.js';
import type { AgentConnections } from './agent-connections.js';

const LINK_MINUTES = 30;
const WARN_DAYS = 7;
const DAY = 86_400_000;
const NOBODYS_KEY = primitives.generateEd25519KeyPair().publicKey;
const sha256hex = (s: string) => createHash('sha256').update(s).digest('hex');
const newId = () => randomBytes(9).toString('base64url');
type Row = Record<string, any>;

interface Deps {
  db: Db;
  trust: TrustDb;
  domain: string;
  publicUrl: string;
  sessionSecret: string;
  members: MemberService;
  governance: GovernanceService;
  signatures: SignatureService;
  roles: RoleService;
  circles: CircleService;
  notifications: NotificationService;
  connections: AgentConnections;
  registry: MembershipRegistry;
}

/** The rule on who may answer for this agent. */
const ruleFor = (r: Row) => (r.hosted ? 'agent.hire' as const : 'agent.sponsor' as const);

export class AgentService {
  readonly #d: Deps;
  readonly #db: Db;
  /** An agent has just been admitted, with this person answering for it. Must not throw. */
  onAdmitted: (identityUuid: string, sponsor: string) => Promise<void> = async () => {};

  constructor(deps: Deps) {
    this.#d = deps;
    this.#db = deps.db;
    deps.signatures.onSigned(AGENT_SPONSORSHIP, (c) => this.#signed(c.subjectId));
  }

  // ── for members ─────────────────────────────────────────────────────────

  async list(m: AuthedMember): Promise<{ agents: AgentView<Date>[]; canAdd: boolean; canHire: boolean; perSponsor: number }> {
    const rows = (await this.#db.query(`${AGENT_SQL} ORDER BY g.status = 'ended', lower(g.name)`)).rows;
    const agents = [];
    for (const r of rows) if (r.status !== 'waiting' || await this.#mayManage(m, r)) agents.push(await this.#view(m, r));
    return { agents, canAdd: await this.#d.governance.can(m, 'agent.sponsor', null), canHire: await this.#d.governance.can(m, 'agent.hire', null), perSponsor: AGENTS_PER_SPONSOR };
  }

  async get(m: AuthedMember, id: string): Promise<{ agent: AgentView<Date> }> {
    const r = await this.#row(id);
    if (r.status === 'waiting' && !(await this.#mayManage(m, r))) throw new IdentityError('No such agent.', 404);
    return { agent: await this.#view(m, r) };
  }

  /** A one-time link for the program that runs the agent. Whoever makes it is asked to be the sponsor. */
  async createLink(m: AuthedMember) {
    await this.#maySponsor(m, 'agent.sponsor');
    const token = randomBytes(24).toString('base64url');
    const expiresAt = new Date(Date.now() + LINK_MINUTES * 60_000);
    await this.#db.query('DELETE FROM app.agent_links WHERE expires_at < now()');
    await this.#db.query('INSERT INTO app.agent_links (token_hash, sponsor, expires_at) VALUES ($1, $2, $3)', [sha256hex(token), m.identityUuid, expiresAt]);
    return { link: buildCoactosLink({ kind: 'agent', instance: this.#d.publicUrl, token }), expiresAt };
  }

  /** Answer for an agent nobody answers for, or for longer for one's own. Returns what to sign on the phone. */
  async sponsor(m: AuthedMember, id: string): Promise<{ ceremonyId: string }> {
    const r = await this.#row(id);
    if (r.status !== 'admitted') throw new IdentityError('This agent is not a member.', 409);
    const rule = ruleFor(r);
    if (r.sponsor !== m.identityUuid) {
      if (r.key_label) throw new IdentityError('This agent is someone’s own, so only that person can answer for it.', 409);
      if (agentState(r) !== 'unsponsored') throw new IdentityError(`${r.sponsor_name} answers for this agent. They have to stop before someone else can.`, 409);
      await this.#maySponsor(m, rule);
    } else {
      await this.#d.governance.require(m, rule, null);
    }
    return { ceremonyId: await this.#ask(m, r) };
  }

  /** The sponsor stops answering for the agent. It can do nothing until someone else does. Someone's own agent goes with them. */
  async stepBack(m: AuthedMember, id: string) {
    const r = await this.#row(id);
    if (r.sponsor !== m.identityUuid) throw new IdentityError('You do not answer for this agent.', 403);
    if (r.key_label) return this.end(m, id);
    await this.#close('identity_uuid = $1', [id], 'the sponsor stopped');
    await this.#d.connections.disconnectAll(id, 'the sponsor stopped');
    await this.#tellAdmins(`${r.name} needs a new sponsor`, `${m.displayName} no longer answers for it. It is paused until someone does.`, id, m.identityUuid);
    return this.get(m, id);
  }

  async pause(m: AuthedMember, id: string, reason: unknown) {
    const r = await this.#managed(m, id);
    const as = r.sponsor === m.identityUuid ? 'sponsor' : 'admin';
    // An admin's pause stands over a sponsor's, so that the sponsor cannot lift it.
    if (r.paused_at && !(as === 'admin' && r.paused_as === 'sponsor')) throw new IdentityError('This agent is already paused.', 409);
    const why = typeof reason === 'string' ? reason.trim().slice(0, 500) : '';
    await this.#db.query('UPDATE app.agents SET paused_at = now(), paused_by = $2, paused_as = $3, pause_reason = $4 WHERE identity_uuid = $1', [id, m.identityUuid, as, why]);
    await this.#tellSponsor(r, `${m.displayName} paused ${r.name}`, why, m.identityUuid);
    return this.get(m, id);
  }

  async resume(m: AuthedMember, id: string) {
    const r = await this.#managed(m, id);
    if (!r.paused_at) throw new IdentityError('This agent is not paused.', 409);
    if (!this.#mayResume(m, r)) {
      throw new IdentityError(r.paused_as === 'admin' ? 'An organization admin paused this agent, so an admin has to resume it.' : 'Its sponsor paused this agent, so its sponsor has to resume it.', 403);
    }
    await this.#db.query("UPDATE app.agents SET paused_at = NULL, paused_by = NULL, paused_as = NULL, pause_reason = '' WHERE identity_uuid = $1", [id]);
    await this.#tellSponsor(r, `${m.displayName} resumed ${r.name}`, '', m.identityUuid);
    return this.get(m, id);
  }

  /** The agent stops being a member: its roles, groups and credentials end. What it did stays on record. */
  async end(m: AuthedMember, id: string) {
    const r = await this.#row(id);
    if (!(await this.#mayManage(m, r))) throw new IdentityError('Only its sponsor or an organization admin can do that.', 403);
    if (r.status === 'ended') throw new IdentityError('This agent has already ended.', 409);
    await this.#end(r, m.identityUuid, 'the agent was ended');
    if (r.status === 'admitted') await this.#tellSponsor(r, `${m.displayName} ended ${r.name}`, 'It is no longer a member, and its roles have ended.', m.identityUuid);
    return this.get(m, id);
  }

  async #end(r: Row, by: string, why: string) {
    const id = r.identity_uuid as string;
    if (r.status === 'admitted') {
      // First, so that it can do nothing while the rest is undone. It counts as ended once all of it is.
      await this.#db.query('UPDATE app.agents SET paused_at = coalesce(paused_at, now()), paused_by = coalesce(paused_by, $2), paused_as = coalesce(paused_as, \'admin\') WHERE identity_uuid = $1', [id, by]);
      await this.#d.connections.disconnectAll(id, why);
      await this.#d.roles.endAll(id, by, why);
      await this.#d.circles.removeEverywhere(id, by, why);
      await this.#d.registry.end({ circleId: null, identityUuid: id, member: { did: r.did, name: r.name }, agent: true, by: await this.#d.registry.who(by), reason: why });
    }
    await this.#db.query("UPDATE app.agents SET status = 'ended', ended_at = now(), ended_by = $2 WHERE identity_uuid = $1", [id, by]);
    await this.#close('identity_uuid = $1', [id], why);
    await this.#d.connections.disconnectAll(id, why);
  }

  /** Someone left the organization. Agents they run themself end here; hired ones wait for someone else to answer for them. */
  async memberLeft(who: { identityUuid: string; displayName: string; by: string; reason: string }) {
    await this.#db.query('UPDATE app.agent_hosting SET role = NULL WHERE asked_by = $1', [who.identityUuid]);
    const rows = (await this.#db.query(
      `${AGENT_SQL} WHERE g.status <> 'ended' AND EXISTS (SELECT 1 FROM app.agent_sponsorships w WHERE w.identity_uuid = g.identity_uuid AND w.sponsor = $1 AND w.status <> 'closed')`, [who.identityUuid],
    )).rows;
    for (const r of rows) {
      if (r.status === 'waiting') await this.turnAway(r.identity_uuid);
      else if (!r.hosted) await this.#end(r, who.by, 'its owner left the organization');
      else if (r.sponsor === who.identityUuid) {
        await this.#close('identity_uuid = $1', [r.identity_uuid], 'the sponsor left the organization');
        await this.#d.connections.disconnectAll(r.identity_uuid, 'the sponsor left the organization');
        await this.#tellAdmins(`${r.name} needs a new sponsor`, `${who.displayName} is no longer a member. It is paused until someone else answers for it.`, r.identity_uuid, who.identityUuid);
      } else await this.#close("identity_uuid = $1 AND sponsor = $2 AND status = 'waiting'", [r.identity_uuid, who.identityUuid], 'the person asked left the organization');
    }
    // Hiring that had not produced a member yet.
    await this.#db.query("DELETE FROM app.agent_hosting WHERE asked_by = $1 AND status IN ('wanted', 'failed') AND NOT EXISTS (SELECT 1 FROM app.agents g WHERE g.identity_uuid = agent_hosting.identity_uuid AND g.status = 'admitted')", [who.identityUuid]);
  }

  /** Every hour: say when a sponsorship ends soon or has ended, and finish an admission that was interrupted. */
  async tick(now = new Date()) {
    const stuck = (await this.#db.query(
      `SELECT s.id FROM app.agent_sponsorships s JOIN app.signature_ceremonies c ON c.id = s.ceremony_id WHERE s.status = 'waiting' AND c.status = 'complete'`,
    )).rows;
    for (const s of stuck) await this.#signed(s.id).catch((err) => console.error('[agents] could not admit:', (err as Error).message));
    const rows = (await this.#db.query(`${AGENT_SQL} WHERE g.status = 'admitted' AND s.id IS NOT NULL`)).rows;
    for (const r of rows) {
      const left = new Date(r.valid_until).getTime() - now.getTime();
      const column = left <= 0 ? 'lapsed_at' : left <= WARN_DAYS * DAY ? 'warned_at' : null;
      if (!column) continue;
      const first = await this.#db.query(`UPDATE app.agent_sponsorships SET ${column} = now() WHERE id = $1 AND ${column} IS NULL`, [r.sponsorship_id]);
      if (!first.rowCount) continue;
      if (left > 0) {
        await this.#tellSponsor(r, `You answer for ${r.name} until ${new Date(r.valid_until).toISOString().slice(0, 10)}`, 'Sign again to keep it working after that.', null);
      } else {
        await this.#tellSponsor(r, `${r.name} is paused`, 'Your time answering for it has ended. Sign again to let it continue.', null);
        await this.#tellAdmins(`${r.name} needs a sponsor`, `${r.sponsor_name}’s time answering for it has ended.`, r.identity_uuid, r.sponsor);
      }
    }
  }

  // ── the agent door ──────────────────────────────────────────────────────

  /** What a link is for, before the agent signs anything. */
  async linkInfo(token: unknown) {
    const l = await this.#link(token);
    return { orgName: (await this.#org()).org_name, domain: this.#d.domain, sponsor: l.display_name as string, expiresAt: l.expires_at as Date };
  }

  /** The agent shows its identity and proves it holds the keys; its sponsor is asked to sign for it. */
  async connect(body: { token?: unknown; name?: unknown; about?: unknown; did?: unknown; rotationLog?: unknown; delegation?: unknown; nonce?: unknown; signature?: unknown; keyLabel?: unknown }) {
    const name = cleanName(body.name);
    if (body.keyLabel !== undefined && (typeof body.keyLabel !== 'string' || !/^[\w-]{16,64}$/.test(body.keyLabel))) throw new IdentityError('keyLabel is not valid.');
    const about = typeof body.about === 'string' ? body.about.trim().slice(0, 500) : '';
    const p = verifyPresentation(body);
    const did = p.vta.did;
    const id = identityUuidOf(did);
    const l = await this.#link(body.token);
    if (typeof body.nonce !== 'string' || !(await this.#d.members.takeChallenge(did, body.nonce))) throw new IdentityError('That challenge is invalid or expired. Try again.', 401);
    verifyContextSignature(p.delegation.signingPublicKey, signedStatement('agent-connect', this.#d.domain, body.nonce, did), body.signature);

    const sponsor: AuthedMember = { identityUuid: l.sponsor, did: l.did, displayName: l.display_name, isOrgAdmin: Boolean(l.is_org_admin) };
    await this.#maySponsor(sponsor, l.hosting_id ? 'agent.hire' : 'agent.sponsor');
    if ((await this.#db.query("SELECT 1 FROM app.members WHERE identity_uuid = $1 AND kind <> 'ai_agent'", [id])).rowCount) throw new IdentityError('This identity belongs to a person here.', 409);
    const before = (await this.#db.query('SELECT status FROM app.agents WHERE identity_uuid = $1', [id])).rows[0];
    if (before?.status === 'admitted') throw new IdentityError('This agent is already a member here.', 409);
    const used = await this.#db.query('UPDATE app.agent_links SET used_at = now() WHERE token_hash = $1 AND used_at IS NULL', [l.token_hash]);
    if (!used.rowCount) throw new IdentityError('This link is not valid (it may have expired or been used).', 404);
    if (before) await this.#close("identity_uuid = $1", [id], 'connected again');
    await this.#db.query(
      `INSERT INTO app.agents (identity_uuid, did, name, about, rotation_log, delegation, key_label) VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (identity_uuid) DO UPDATE SET name = EXCLUDED.name, about = EXCLUDED.about, rotation_log = EXCLUDED.rotation_log,
         delegation = EXCLUDED.delegation, key_label = EXCLUDED.key_label, status = 'waiting', created_at = now(), paused_at = NULL, paused_by = NULL, paused_as = NULL,
         pause_reason = '', ended_at = NULL, ended_by = NULL, ai_use = NULL`,
      [id, did, name, about, body.rotationLog, body.delegation, body.keyLabel ?? null],
    );
    if (l.hosting_id) await this.#db.query("UPDATE app.agent_hosting SET identity_uuid = $2, status = 'made' WHERE id = $1 AND status = 'wanted'", [l.hosting_id, id]);
    const ceremonyId = await this.#ask(sponsor, await this.#row(id));
    await this.#d.notifications.notify([sponsor.identityUuid], {
      kind: 'agent.to_sponsor', title: `Will you answer for ${name}?`, body: body.keyLabel ? 'You made this agent on your phone. Sign for it there.' : l.hosting_id ? 'The agent you asked for is ready to join. Sign for it on your phone.' : 'An AI agent asks to join with you as its sponsor. Compare its code, then sign on your phone.', link: `sign/${ceremonyId}`,
    });
    return { orgName: (await this.#org()).org_name, did, sponsor: sponsor.displayName };
  }

  /** As with people's sign-in: until the signature is proven, every failure gets the same answer. */
  async login(body: { did?: unknown; nonce?: unknown; signature?: unknown; delegation?: unknown }) {
    const { did, nonce } = body;
    if (typeof did !== 'string' || typeof nonce !== 'string') throw new IdentityError('did and nonce are required');
    const failed = () => new IdentityError('Sign-in did not work.', 401);
    if (!(await this.#d.members.takeChallenge(did, nonce))) throw failed();
    const r = (await this.#db.query(`${AGENT_SQL} WHERE g.did = $1`, [did])).rows[0] as Row | undefined;
    let key: Uint8Array | null = null;
    if (r) {
      try { key = verifyPresentation({ did, rotationLog: r.rotation_log, delegation: body.delegation }).delegation.signingPublicKey; } catch { /* the answer below */ }
    }
    const good = signatureVerifies(key ?? NOBODYS_KEY, signedStatement('agent-login', this.#d.domain, nonce, did), body.signature);
    if (!r || !key || !good) throw failed();
    this.#mayAct(r);
    const { token, expiresAt } = issueAccessToken(this.#d.sessionSecret, { sub: r.identity_uuid, did, aud: this.#d.domain }, undefined, 'agent');
    return { accessToken: token, expiresAt };
  }

  async authenticate(authorization: string | undefined): Promise<AuthedMember> {
    const token = authorization?.startsWith('Bearer ') ? authorization.slice(7) : null;
    const claims = token ? verifyAccessToken(this.#d.sessionSecret, token, this.#d.domain, undefined, 'agent') : null;
    const r = claims && (await this.#db.query(`${AGENT_SQL} WHERE g.identity_uuid = $1`, [claims.sub])).rows[0];
    if (!r) throw new IdentityError('Sign in required.', 401);
    this.#mayAct(r);
    if (!await this.#d.registry.standing(r.identity_uuid)) throw new IdentityError('This agent is not a member any more.', 403);
    return { identityUuid: r.identity_uuid, did: r.did, displayName: r.name, isOrgAdmin: false, agent: true };
  }

  /** An AI tool its sponsor connected: it may do what the agent may, for as long as that same person answers for the agent. */
  async authenticateTool(authorization: string | undefined): Promise<{ agent: AuthedMember; redirectUri: string }> {
    const c = await this.#d.connections.session(authorization);
    const r = c && (await this.#db.query(`${AGENT_SQL} WHERE g.identity_uuid = $1`, [c.agentId])).rows[0];
    if (!c || !r || (r.sponsor && r.sponsor !== c.sponsor)) throw new IdentityError('Sign in required.', 401);
    this.#mayAct(r);
    if (!await this.#d.registry.standing(r.identity_uuid)) throw new IdentityError('This agent is not a member any more.', 403);
    return { agent: { identityUuid: r.identity_uuid, did: r.did, displayName: r.name, isOrgAdmin: false, agent: true }, redirectUri: c.redirectUri };
  }

  /** A code for one AI tool to work as this agent. */
  async connectCode(m: AuthedMember, id: string): Promise<AgentConnectCode<Date>> {
    await this.#row(id);
    return this.#d.connections.createCode(m, id);
  }

  async disconnectTool(m: AuthedMember, id: string, toolId: string) {
    const r = await this.#managed(m, id);
    await this.#d.connections.disconnect(id, toolId, m.displayName);
    await this.#tellSponsor(r, `${m.displayName} disconnected an AI tool from ${r.name}`, '', m.identityUuid);
    return this.get(m, id);
  }

  async self(a: AuthedMember): Promise<AgentSelf<Date>> {
    const r = await this.#row(a.identityUuid);
    const roles = (await this.#db.query(
      `SELECT x.id, x.status, x.ceremony_id, r.name, r.purpose, r.responsibilities, r.decision_rights, c.name AS circle_name, o.display_name AS offered_by
         FROM app.role_assignments x JOIN app.roles r ON r.id = x.role_id LEFT JOIN app.circles c ON c.id = r.circle_id
         JOIN app.members o ON o.identity_uuid = x.offered_by
        WHERE x.identity_uuid = $1 AND x.status IN ('offered', 'accepted') ORDER BY x.status, lower(r.name)`, [a.identityUuid],
    )).rows;
    return {
      did: r.did, name: r.name, organization: (await this.#org()).org_name, sponsor: r.sponsor_name, validUntil: r.valid_until,
      roles: roles.map((x) => ({
        assignmentId: x.id, status: x.status, ceremonyId: x.status === 'offered' ? x.ceremony_id : null, name: x.name, purpose: x.purpose,
        responsibilities: x.responsibilities, decisionRights: x.decision_rights, circleName: x.circle_name, offeredBy: x.offered_by,
      })),
    };
  }

  /** The program that runs the agent says what it has used. The sponsor hears it once when the agent has to stop. */
  async reportUse(a: AuthedMember, body: Record<string, unknown>): Promise<{ ok: true }> {
    const count = (v: unknown, what: string): number => {
      if (!Number.isInteger(v) || (v as number) < 0 || (v as number) > 1e9) throw new IdentityError(`${what} must be a whole number, 0 or more.`);
      return v as number;
    };
    if (typeof body.month !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(body.month)) throw new IdentityError('month must look like 2027-01.');
    if (body.state !== 'ok' && body.state !== 'resting' && body.state !== 'trouble') throw new IdentityError('state must be ok, resting or trouble.');
    const use: AgentUse = { month: body.month, spentCents: count(body.spentCents, 'spentCents'), limitCents: count(body.limitCents, 'limitCents'), runs: count(body.runs, 'runs'), state: body.state };
    const r = await this.#row(a.identityUuid);
    const before = r.ai_use as AgentUse | null;
    await this.#db.query('UPDATE app.agents SET ai_use = $2 WHERE identity_uuid = $1', [a.identityUuid, JSON.stringify(use)]);
    if (use.state !== 'ok' && (before?.state !== use.state || before.month !== use.month)) {
      const [title, text] = use.state === 'resting'
        ? [`${r.name} has no AI allowance left`, 'It starts no new work until it has some again: next month, or when a limit is raised.']
        : [`${r.name} could not work`, 'Its last attempts failed. Whoever runs it can see why.'];
      await this.#tellSponsor(r, title, text, null);
    }
    return { ok: true };
  }

  /** An agent signs one thing: its acceptance of a role offered to it. Never an agreement, a decision or a sponsorship. */
  async signable(a: AuthedMember, ceremonyId: string): Promise<string> {
    const c = (await this.#db.query(
      `SELECT c.artifact_type FROM app.signature_ceremonies c JOIN app.ceremony_signers s ON s.ceremony_id = c.id
        WHERE c.id = $1 AND s.identity_uuid = $2 AND s.intent = 'accept'`, [ceremonyId, a.identityUuid],
    )).rows[0];
    if (c?.artifact_type !== 'role-assignment') throw new IdentityError('There is nothing for you to sign here.', 403);
    return ceremonyId;
  }

  // ── sponsorship ─────────────────────────────────────────────────────────

  /** Prepare a sponsor credential for this person to sign; an earlier one they had not signed is dropped. */
  async #ask(m: AuthedMember, agent: Row): Promise<string> {
    const org = await this.#org();
    await this.#close("identity_uuid = $1 AND sponsor = $2 AND status = 'waiting'", [agent.identity_uuid, m.identityUuid], 'asked again');
    const id = newId();
    const validUntil = new Date(Date.now() + SPONSORSHIP_DAYS * DAY);
    const statement = buildSponsorStatement({
      id, organization: { name: org.org_name, did: org.vtn_did }, agent: { did: agent.did, name: agent.name, about: agent.about },
      sponsor: { did: m.did, name: m.displayName }, validUntil,
    });
    const client = await this.#db.connect();
    try {
      await client.query('BEGIN');
      const ceremonyId = await this.#d.signatures.create(client, {
        artifactType: AGENT_SPONSORSHIP, artifactId: `urn:coactos:${org.vtn_identity_uuid}:${AGENT_SPONSORSHIP}:${id}`, artifact: statement,
        subjectId: id, createdBy: m.identityUuid, signers: [{ identityUuid: m.identityUuid, intent: SPONSOR_INTENT, communityDid: org.vtn_did }],
      });
      await client.query('INSERT INTO app.agent_sponsorships (id, identity_uuid, sponsor, ceremony_id, valid_until) VALUES ($1, $2, $3, $4, $5)',
        [id, agent.identity_uuid, m.identityUuid, ceremonyId, validUntil]);
      await client.query('COMMIT');
      return ceremonyId;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  /** The sponsor has signed: check the credential, admit the agent if it is new, and put the sponsorship in force. */
  async #signed(sponsorshipId: string): Promise<void> {
    const s = (await this.#db.query("SELECT * FROM app.agent_sponsorships WHERE id = $1 AND status = 'waiting'", [sponsorshipId])).rows[0];
    if (!s) return;
    const r = await this.#row(s.identity_uuid);
    if (r.status === 'ended') return;
    const c = await this.#d.signatures.view(s.ceremony_id);
    const statement = c.artifact as SponsorStatement;
    verifySponsorCredential(c.signers[0].vc, { statement, sponsorLog: await storedLog(this.#d.trust.ds, c.signers[0].did) });
    if (r.status === 'waiting') await this.#admit(r, { did: statement.sponsor.did, name: statement.sponsor.name });
    await this.#close("identity_uuid = $1 AND id <> $2", [s.identity_uuid, s.id], 'signed again');
    await this.#db.query("UPDATE app.agent_sponsorships SET status = 'active', signed_at = now() WHERE id = $1 AND status = 'waiting'", [s.id]);
    if (r.status === 'waiting') {
      await this.#db.query("UPDATE app.agents SET status = 'admitted', admitted_at = now() WHERE identity_uuid = $1 AND status = 'waiting'", [r.identity_uuid]);
      await this.#tellAdmins(`${r.name} joined as an AI agent`, `${statement.sponsor.name} answers for it.`, r.identity_uuid, s.sponsor);
      await this.onAdmitted(r.identity_uuid, s.sponsor);
    }
  }

  /** Register its identity and issue its membership credential, which says it is an AI agent. Safe to repeat. */
  async #admit(r: Row, sponsor: { did: string; name: string }) {
    const ds = this.#d.trust.ds;
    const p = verifyPresentation({ did: r.did, rotationLog: r.rotation_log, delegation: r.delegation });
    const identity = await registerIdentity(ds, p, r.name, this.#d.members.routingHandle(r.identity_uuid), 'ai_agent');
    await this.#d.registry.admit({ circleId: null, identityUuid: identity.uuid, member: { did: r.did, name: r.name }, agent: true, by: sponsor, note: `${sponsor.name} answers for this AI agent.` });
    await this.#db.query(
      `INSERT INTO app.members (identity_uuid, did, display_name, kind) VALUES ($1, $2, $3, 'ai_agent')
       ON CONFLICT (identity_uuid) DO UPDATE SET display_name = EXCLUDED.display_name, joined_at = now()`, [r.identity_uuid, r.did, r.name]);
  }

  /** Close sponsorships that are open or in force, and revoke their credentials. */
  async #close(where: string, params: unknown[], why: string) {
    const rows = (await this.#db.query(`SELECT id, ceremony_id FROM app.agent_sponsorships WHERE status <> 'closed' AND ${where}`, params)).rows;
    for (const s of rows) {
      await this.#db.query("UPDATE app.agent_sponsorships SET status = 'closed', closed_at = now(), close_reason = $2 WHERE id = $1", [s.id, why]);
      await this.#d.signatures.revoke(s.ceremony_id, why);
    }
  }

  // ── helpers ─────────────────────────────────────────────────────────────

  async requireMayHire(m: AuthedMember): Promise<void> {
    await this.#maySponsor(m, 'agent.hire');
  }

  /** One that asked to join and never can, because its keys are gone. */
  async turnAway(id: string): Promise<void> {
    const r = await this.#db.query("UPDATE app.agents SET status = 'ended', ended_at = now() WHERE identity_uuid = $1 AND status = 'waiting'", [id]);
    if (r.rowCount) await this.#close('identity_uuid = $1', [id], 'it could not be set up');
  }

  /** The rule allows it, and they do not already answer for as many as one person may. */
  async #maySponsor(m: AuthedMember, rule: 'agent.hire' | 'agent.sponsor') {
    await this.#d.governance.require(m, rule, null);
    const n = (await this.#db.query(
      `SELECT count(DISTINCT s.identity_uuid)::int AS n FROM app.agent_sponsorships s JOIN app.agents g ON g.identity_uuid = s.identity_uuid
        WHERE s.sponsor = $1 AND s.status = 'active' AND g.status = 'admitted'`, [m.identityUuid],
    )).rows[0].n;
    if (n >= AGENTS_PER_SPONSOR) throw new IdentityError(`One person can answer for at most ${AGENTS_PER_SPONSOR} agents.`, 409);
  }

  /** Its sponsor (or whoever has been asked to be) and organization admins. */
  async #mayManage(m: AuthedMember, r: Row): Promise<boolean> {
    if (m.isOrgAdmin || r.sponsor === m.identityUuid) return true;
    return r.status === 'waiting' && Boolean((await this.#db.query(
      "SELECT 1 FROM app.agent_sponsorships WHERE identity_uuid = $1 AND sponsor = $2 AND status = 'waiting'", [r.identity_uuid, m.identityUuid],
    )).rowCount);
  }

  /** What an agent did is for its sponsor and organization admins. */
  async requireMayManage(m: AuthedMember, id: string): Promise<void> {
    if (!(await this.#mayManage(m, await this.#row(id)))) throw new IdentityError('Only its sponsor or an organization admin can see that.', 403);
  }

  async #managed(m: AuthedMember, id: string): Promise<Row> {
    const r = await this.#row(id);
    if (!(await this.#mayManage(m, r))) throw new IdentityError('Only its sponsor or an organization admin can do that.', 403);
    if (r.status !== 'admitted') throw new IdentityError('This agent is not a member.', 409);
    return r;
  }

  #mayResume(m: AuthedMember, r: Row): boolean {
    return r.paused_as === 'admin' ? m.isOrgAdmin : r.sponsor === m.identityUuid;
  }

  /** Throws, with the reason, unless the agent may act now. */
  #mayAct(r: Row) {
    const words = {
      waiting: 'The sponsor has not signed yet.', paused: 'This agent is paused.', ended: 'This agent is no longer a member.',
      unsponsored: 'Nobody answers for this agent now, so it is paused until a member does.', active: null,
    }[agentState(r)];
    if (words) throw new IdentityError(words, 403);
  }

  async #view(m: AuthedMember, r: Row): Promise<AgentView<Date>> {
    const state = agentState(r);
    const manage = await this.#mayManage(m, r);
    const toSign = (await this.#db.query(
      "SELECT ceremony_id FROM app.agent_sponsorships WHERE identity_uuid = $1 AND sponsor = $2 AND status = 'waiting'", [r.identity_uuid, m.identityUuid],
    )).rows[0]?.ceremony_id ?? null;
    const roles = (await this.#db.query(
      `SELECT r.id, r.name, r.circle_id, c.name AS circle_name FROM app.role_assignments a JOIN app.roles r ON r.id = a.role_id LEFT JOIN app.circles c ON c.id = r.circle_id
        WHERE a.identity_uuid = $1 AND a.status = 'accepted' AND ${openCircleSql('r.circle_id', '$2', '$3')} ORDER BY lower(r.name)`,
      [r.identity_uuid, m.identityUuid, m.isOrgAdmin],
    )).rows;
    const pausedBy = r.paused_at && (await this.#db.query('SELECT display_name FROM app.members WHERE identity_uuid = $1', [r.paused_by])).rows[0]?.display_name;
    const live = r.status === 'admitted';
    const mine = r.sponsor === m.identityUuid;
    const hosting = r.status === 'ended' ? null : await hostingOf(this.#db, r.identity_uuid);
    return {
      id: r.identity_uuid, did: r.did, name: r.name, about: r.about, state, outside: !r.hosted, code: agentCode(r.did), createdAt: r.created_at, endedAt: r.ended_at ?? null,
      sponsor: r.sponsor_did ? { did: r.sponsor_did, displayName: r.sponsor_name } : null, validUntil: r.valid_until ?? null,
      paused: live && r.paused_at ? { by: pausedBy, as: r.paused_as, at: r.paused_at, reason: r.pause_reason } : null,
      roles: roles.map((x) => ({ id: x.id, name: x.name, circleId: x.circle_id ?? null, circleName: x.circle_name })),
      toSign, use: manage ? r.ai_use ?? null : null, hosting: manage ? hosting : null,
      hire: r.status === 'ended' ? null : await hireOf(this.#db, r.identity_uuid, m.identityUuid),
      keys: r.key_label && r.status !== 'ended' && (mine || toSign) ? { label: r.key_label, log: r.rotation_log } : null,
      tools: manage && live ? await this.#d.connections.list(r.identity_uuid) : [],
      can: {
        pause: live && manage && (!r.paused_at || (!mine && r.paused_as === 'sponsor')),
        resume: live && manage && Boolean(r.paused_at) && this.#mayResume(m, r),
        end: manage && r.status !== 'ended',
        sponsor: live && (mine || (state === 'unsponsored' && !r.key_label)) && await this.#d.governance.can(m, ruleFor(r), null),
        stepBack: live && mine && !r.key_label,
        connect: live && mine && !hosting,
      },
    };
  }

  async #row(id: string): Promise<Row> {
    const r = (await this.#db.query(`${AGENT_SQL} WHERE g.identity_uuid = $1`, [id])).rows[0];
    if (!r) throw new IdentityError('No such agent.', 404);
    return r;
  }

  async #link(token: unknown): Promise<Row> {
    const l = (await this.#db.query(
      `SELECT l.*, m.did, m.display_name, m.is_org_admin FROM app.agent_links l JOIN app.members m ON m.identity_uuid = l.sponsor
        WHERE l.token_hash = $1 AND l.used_at IS NULL AND l.expires_at > now()`, [sha256hex(String(token ?? ''))],
    )).rows[0];
    if (!l) throw new IdentityError('This link is not valid (it may have expired or been used).', 404);
    return l;
  }

  async #org() {
    return (await this.#db.query('SELECT org_name, vtn_did, vtn_identity_uuid FROM app.instance WHERE id = 1')).rows[0] as { org_name: string; vtn_did: string; vtn_identity_uuid: string };
  }

  async #tellSponsor(r: Row, title: string, body: string, actor: string | null) {
    if (r.sponsor) await this.#d.notifications.notify([r.sponsor], { kind: 'agent.changed', title, body, link: `agent/${r.identity_uuid}`, actor });
  }

  async #tellAdmins(title: string, body: string, agentId: string, actor: string) {
    const admins = (await this.#db.query('SELECT identity_uuid FROM app.members WHERE is_org_admin')).rows.map((x) => x.identity_uuid as string);
    await this.#d.notifications.notify(admins, { kind: 'agent.changed', title, body, link: `agent/${agentId}`, actor });
  }
}
