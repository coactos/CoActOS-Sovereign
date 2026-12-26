/**
 * Agents that an agent service runs for this organization.
 *
 *   member  → POST /org/agents/hosting   → on the list, with how it should work and what it may cost
 *   service → POST /agent-host/sync      → what it has, answered with everything that is wanted of it
 *   service → POST /agent/connect        → as every agent does; the member then signs on their phone
 *
 * The service signs in with a token it shares with this server, and only ever asks. It gets no
 * say over what an agent may do here: each agent has its own identity, sponsor and roles.
 */
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { checkHosting, type AgentHosting, type HostPlan, type HostingInfo, type HostingLimits, type HostingSettings } from '@coactos/client-core/agent-hosting';
import { buildCoactosLink } from '@coactos/client-core/protocol';
import type { Db } from '../db/sqlite.js';
import { IdentityError } from '../identity/member-identity.js';
import { cleanName, type AuthedMember } from '../identity/member-service.js';
import type { AgentService } from './agent-service.js';

const LINK_MINUTES = 30;
/** The service asks every 20 seconds or so. After this long without a word it counts as away. */
const AWAY_MS = 5 * 60_000;
const LEAST_TOKEN = 32;
const sha256 = (s: string) => createHash('sha256').update(s).digest();
type Row = Record<string, any>;

const limitsOf = (h: Row): HostingLimits => ({ slots: h.slots, mostRunCents: h.most_run_cents, mostMonthCents: h.most_month_cents });
const hostRow = async (db: Db): Promise<Row | undefined> => (await db.query('SELECT * FROM app.agent_host WHERE id = 1')).rows[0];
const checked = (settings: unknown, limits: HostingLimits): HostingSettings => {
  try { return checkHosting(settings, limits); } catch (err) { throw new IdentityError((err as Error).message); }
};

/** How the service runs this agent, or null when it does not. */
export async function hostingOf(db: Db, identityUuid: string): Promise<AgentHosting | null> {
  const r = (await db.query("SELECT settings, version, applied, error FROM app.agent_hosting WHERE identity_uuid = $1 AND status = 'made'", [identityUuid])).rows[0];
  const h = r && await hostRow(db);
  return h ? { settings: r.settings, limits: limitsOf(h), pending: r.applied < r.version, error: r.error } : null;
}

export class AgentHostingService {
  readonly #db: Db;
  readonly #agents: AgentService;
  readonly #publicUrl: string;
  readonly #secret: string;
  readonly #token: Buffer | null;

  /** `token`: what the agent service signs in with (COACTOS_AGENTS_TOKEN). Without it there are no hosted agents. */
  constructor(deps: { db: Db; agents: AgentService; publicUrl: string; sessionSecret: string; token?: string }) {
    if (deps.token && deps.token.length < LEAST_TOKEN) throw new Error(`COACTOS_AGENTS_TOKEN must have at least ${LEAST_TOKEN} characters.`);
    this.#db = deps.db;
    this.#agents = deps.agents;
    this.#publicUrl = deps.publicUrl;
    this.#secret = deps.sessionSecret;
    this.#token = deps.token ? sha256(deps.token) : null;
  }

  // ── for members ─────────────────────────────────────────────────────────

  /** What a member who may add agents sees. Null when this organization has no agent service. */
  async info(m: AuthedMember): Promise<HostingInfo | null> {
    const h = this.#token ? await hostRow(this.#db) : undefined;
    if (!h) return null;
    const rows = (await this.#db.query(
      `SELECT h.*, p.display_name FROM app.agent_hosting h JOIN app.members p ON p.identity_uuid = h.asked_by
        WHERE h.status IN ('wanted', 'failed') ORDER BY h.created_at, h.id`,
    )).rows;
    return {
      ...limitsOf(h), answering: Date.now() - new Date(h.seen_at).getTime() < AWAY_MS, used: await this.#used(),
      orders: rows.filter((r) => m.isOrgAdmin || r.asked_by === m.identityUuid).map((r) => ({
        id: r.id, name: r.name, about: r.about, state: r.status === 'failed' ? 'failed' : 'making', error: r.error, settings: r.settings, askedBy: r.display_name,
      })),
    };
  }

  async order(m: AuthedMember, body: { name?: unknown; about?: unknown; settings?: unknown }): Promise<{ id: string }> {
    const h = await this.#host();
    await this.#agents.requireMaySponsor(m);
    const name = cleanName(body.name);
    const about = typeof body.about === 'string' ? body.about.trim().slice(0, 500) : '';
    const settings = checked(body.settings, limitsOf(h));
    const same = await this.#db.query(
      `SELECT 1 FROM app.agents WHERE status <> 'ended' AND lower(name) = lower($1)
       UNION ALL SELECT 1 FROM app.agent_hosting WHERE status IN ('wanted', 'failed') AND lower(name) = lower($1)`, [name]);
    if (same.rowCount) throw new IdentityError(`There is already an agent called ${name}.`, 409);
    const id = randomBytes(9).toString('base64url');
    await this.#take(h, (room) => this.#db.query(
      `INSERT INTO app.agent_hosting (id, name, about, asked_by, settings) SELECT $1, $2, $3, $4, $5 WHERE ${room}`, [id, name, about, m.identityUuid, JSON.stringify(settings)]));
    return { id };
  }

  async retry(m: AuthedMember, id: string): Promise<{ ok: true }> {
    const h = await this.#host();
    const r = await this.#order(m, id);
    if (r.status !== 'failed') throw new IdentityError('It is being set up already.', 409);
    await this.#take(h, (room) => this.#db.query(
      `UPDATE app.agent_hosting SET status = 'wanted', error = '', tries = tries + 1 WHERE id = $1 AND status = 'failed' AND ${room}`, [id]));
    return { ok: true };
  }

  async cancel(m: AuthedMember, id: string): Promise<{ ok: true }> {
    await this.#order(m, id);
    const r = await this.#db.query("DELETE FROM app.agent_hosting WHERE id = $1 AND status IN ('wanted', 'failed')", [id]);
    if (!r.rowCount) throw new IdentityError('It is here already. End it on its page instead.', 409);
    await this.#db.query('DELETE FROM app.agent_links WHERE hosting_id = $1', [id]);
    return { ok: true };
  }

  /** Change how an agent works and what it may cost. The service takes it up the next time it asks. */
  async change(m: AuthedMember, identityUuid: string, body: { settings?: unknown }): Promise<void> {
    await this.#agents.requireMayManage(m, identityUuid);
    const settings = checked(body.settings, limitsOf(await this.#host()));
    const r = await this.#db.query(
      "UPDATE app.agent_hosting SET settings = $2, version = version + 1, error = '' WHERE identity_uuid = $1 AND status = 'made'", [identityUuid, JSON.stringify(settings)]);
    if (!r.rowCount) throw new IdentityError('This agent does not run on the agent service.', 409);
  }

  // ── for the agent service ───────────────────────────────────────────────

  requireHost(authorization: string | undefined): void {
    const given = authorization?.startsWith('Bearer ') ? authorization.slice(7) : '';
    if (!this.#token || !timingSafeEqual(sha256(given), this.#token)) throw new IdentityError('Sign in required.', 401);
  }

  async sync(raw: unknown): Promise<HostPlan> {
    const body = (raw ?? {}) as Record<string, any>;
    const n = (v: unknown, most: number) => {
      if (!Number.isInteger(v) || (v as number) < 0 || (v as number) > most) throw new IdentityError('The limits are not valid.');
      return v as number;
    };
    const limits: HostingLimits = { slots: n(body.limits?.slots, 1000), mostRunCents: n(body.limits?.mostRunCents, 1e6), mostMonthCents: n(body.limits?.mostMonthCents, 1e7) };
    await this.#db.query(
      `INSERT INTO app.agent_host (id, seen_at, slots, most_run_cents, most_month_cents) VALUES (1, now(), $1, $2, $3)
       ON CONFLICT (id) DO UPDATE SET seen_at = now(), slots = EXCLUDED.slots, most_run_cents = EXCLUDED.most_run_cents, most_month_cents = EXCLUDED.most_month_cents`,
      [limits.slots, limits.mostRunCents, limits.mostMonthCents]);

    for (const f of Array.isArray(body.failed) ? body.failed : []) await this.#failed(String(f?.id), String(f?.error ?? '').slice(0, 400));
    const has = (Array.isArray(body.has) ? body.has : []) as Row[];
    for (const x of has) await this.#hasIt(x, limits);
    const here = new Set(has.map((x) => x.id).filter(Boolean));

    const rows = (await this.#db.query(
      `SELECT h.*, g.did, g.status AS agent_status FROM app.agent_hosting h LEFT JOIN app.agents g ON g.identity_uuid = h.identity_uuid
        WHERE h.status IN ('wanted', 'made') ORDER BY h.created_at, h.id`,
    )).rows;
    const agents: HostPlan['agents'] = [];
    for (const r of rows) {
      const want = r.status === 'wanted' ? 'make' : r.agent_status === 'ended' ? 'remove' : 'keep';
      if (want === 'remove' && !here.has(r.id)) {
        await this.#db.query("UPDATE app.agent_hosting SET status = 'gone' WHERE id = $1", [r.id]);
        continue;
      }
      agents.push({ id: r.id, want, did: r.did ?? null, link: want === 'make' ? await this.#link(r) : null, name: r.name, about: r.about, version: r.version, settings: r.settings });
    }
    return { agents };
  }

  /** What the service says of one agent it has. One that was made at the service itself becomes part of the list. */
  async #hasIt(x: Row, limits: HostingLimits): Promise<void> {
    const settings = () => { try { return JSON.stringify(checkHosting(x.settings, { ...limits, mostRunCents: 1e6, mostMonthCents: 1e7 })); } catch { return null; } };
    if (typeof x.id === 'string') {
      if (!Number.isInteger(x.version)) return;
      const changed = x.settings ? settings() : null; // changed at the service, unless someone has changed it here since
      if (changed) await this.#db.query("UPDATE app.agent_hosting SET settings = $3 WHERE id = $1 AND version = $2 AND status = 'made'", [x.id, x.version, changed]);
      await this.#db.query("UPDATE app.agent_hosting SET applied = $2 WHERE id = $1 AND applied <> $2 AND status = 'made'", [x.id, x.version]);
      return;
    }
    const own = settings();
    if (typeof x.did !== 'string' || !own) return;
    await this.#db.query(
      `INSERT INTO app.agent_hosting (id, identity_uuid, name, about, asked_by, settings, applied, status)
       SELECT $1, g.identity_uuid, g.name, g.about, s.sponsor, $3, 1, 'made' FROM app.agents g JOIN app.agent_sponsorships s ON s.identity_uuid = g.identity_uuid AND s.status = 'active'
        WHERE g.did = $2 AND g.status = 'admitted' ON CONFLICT DO NOTHING`, [randomBytes(9).toString('base64url'), x.did, own]);
  }

  async #failed(id: string, error: string): Promise<void> {
    const r = (await this.#db.query(
      "SELECT h.*, g.status AS agent_status FROM app.agent_hosting h LEFT JOIN app.agents g ON g.identity_uuid = h.identity_uuid WHERE h.id = $1 AND h.status IN ('wanted', 'made')", [id])).rows[0];
    if (!r) return;
    if (r.status === 'made' && r.agent_status !== 'waiting') {
      await this.#db.query('UPDATE app.agent_hosting SET error = $2 WHERE id = $1', [id, error]);
      return;
    }
    if (r.identity_uuid) await this.#agents.turnAway(r.identity_uuid); // it asked to join, but its keys are lost
    await this.#db.query("UPDATE app.agent_hosting SET status = 'failed', identity_uuid = NULL, error = $2 WHERE id = $1", [id, error]);
  }

  /** The link an agent joins with. The same one each time it is asked for, so that asking again costs nothing. */
  async #link(r: Row): Promise<string> {
    const token = createHmac('sha256', this.#secret).update(`agent-hosting:${r.id}:${r.tries}`).digest('base64url');
    await this.#db.query(
      `INSERT INTO app.agent_links (token_hash, sponsor, expires_at, hosting_id) VALUES ($1, $2, $3, $4)
       ON CONFLICT (token_hash) DO UPDATE SET expires_at = EXCLUDED.expires_at`,
      [sha256(token).toString('hex'), r.asked_by, new Date(Date.now() + LINK_MINUTES * 60_000), r.id]);
    return buildCoactosLink({ kind: 'agent', instance: this.#publicUrl, token });
  }

  // ── helpers ─────────────────────────────────────────────────────────────

  async #host(): Promise<Row> {
    const h = this.#token ? await hostRow(this.#db) : undefined;
    if (!h) throw new IdentityError('This organization has no agent service.', 409);
    return h;
  }

  async #order(m: AuthedMember, id: string): Promise<Row> {
    const r = (await this.#db.query("SELECT * FROM app.agent_hosting WHERE id = $1 AND status <> 'gone'", [id])).rows[0];
    if (!r || !(m.isOrgAdmin || r.asked_by === m.identityUuid)) throw new IdentityError('No such agent.', 404);
    return r;
  }

  static readonly #COUNT = `(SELECT count(*) FROM app.agent_hosting x LEFT JOIN app.agents y ON y.identity_uuid = x.identity_uuid
    WHERE x.status = 'wanted' OR (x.status = 'made' AND y.status <> 'ended'))`;

  async #used(): Promise<number> {
    return Number((await this.#db.query(`SELECT ${AgentHostingService.#COUNT} AS n`)).rows[0].n);
  }

  /** Counted in the same statement that takes the place, so that two people cannot take the last one. */
  async #take(h: Row, write: (room: string) => Promise<{ rowCount: number | null }>): Promise<void> {
    if (!(await write(`${AgentHostingService.#COUNT} < ${Number(h.slots)}`)).rowCount) {
      throw new IdentityError(h.slots ? `This organization can have ${h.slots} hosted agent${h.slots === 1 ? '' : 's'} at a time, and has ${h.slots === 1 ? 'it' : 'them'}.` : 'Hosted agents are not switched on for this organization.', 409);
    }
  }
}
