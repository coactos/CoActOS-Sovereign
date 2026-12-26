/**
 * Which organizations may have hosted agents, how many, and at what cost.
 *
 * The agent server opens no port, so it asks here every 20 seconds or so: it says what its agents
 * cost, and is told what each organization may have. It has a ceiling of its own that nothing
 * here can raise. An organization's server and the agent server share a token, made here. For an
 * organization hosted here it goes into that server's `.env`; anyone else has to put it there.
 */
import type { FastifyInstance } from 'fastify';
import { createHash, randomBytes } from 'node:crypto';
import type { ControlDb, TenantRow } from './db.js';
import { limiter, same, type Auth } from './auth.js';
import { CtlError, type Upgrader } from './types.js';

const CODE_MS = 15 * 60_000;
/** Not heard from for this long: it is not working. */
const SILENT_S = 180;
const hashOf = (s: string) => createHash('sha256').update(s).digest('hex');
/** Says which token someone has, without giving it away. */
const markOf = (token: string) => hashOf(token).slice(0, 16);

interface OrgRow { address: string; slots: number; most_run_cents: number; most_month_cents: number; token: string; placed: number }
export interface AgentLimits { slots: number; mostRunCents: number; mostMonthCents: number }

export interface ReportedAgent { name: string; spentCents: number; monthCents: number; runs: number; state: 'ready' | 'working' | 'held'; note: string }
/** What the agent server says, as far as it could be read. */
export interface AgentReport {
  spentCents: number;
  ceilingCents: number | null;
  orgs: Array<AgentLimits & { address: string; managed: boolean; mark: string; spentCents: number; note: string; agents: ReportedAgent[] }>;
  /** Agents of organizations that can't get any in their app. */
  others: ReportedAgent[];
}
export interface AgentOrg {
  address: string;
  /** What was set here. Null: it was set at the agent server. */
  wanted: AgentLimits | null;
  /** What the agent server goes by now. Null: it has not taken it over yet. */
  now: AgentReport['orgs'][number] | null;
  /** The token is not in its `.env` yet, because its server could not be restarted. */
  unplaced: boolean;
}
export interface AgentsView {
  server: 'none' | 'silent' | 'working';
  heardAt: number | null;
  spentCents: number;
  ceilingCents: number | null;
  orgs: AgentOrg[];
  others: ReportedAgent[];
}

const num = (v: unknown, most = 1e9): number => (typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.min(most, Math.round(v))) : 0);
const text = (v: unknown, most: number): string => (typeof v === 'string' ? v.slice(0, most) : '');
const list = (v: unknown): any[] => (Array.isArray(v) ? v.slice(0, 2000) : []);
const readAgent = (a: any): ReportedAgent => ({
  name: text(a?.name, 80), spentCents: num(a?.spentCents), monthCents: num(a?.monthCents), runs: num(a?.runs),
  state: a?.state === 'working' || a?.state === 'held' ? a.state : 'ready', note: text(a?.note, 400),
});
const readReport = (r: any): AgentReport => ({
  spentCents: num(r?.spentCents), ceilingCents: typeof r?.ceilingCents === 'number' ? num(r.ceilingCents) : null,
  orgs: list(r?.orgs).map((o) => ({
    address: text(o?.address, 300), managed: o?.managed === true, mark: text(o?.mark, 16), spentCents: num(o?.spentCents), note: text(o?.note, 400),
    slots: num(o?.slots), mostRunCents: num(o?.mostRunCents), mostMonthCents: num(o?.mostMonthCents), agents: list(o?.agents).map(readAgent),
  })),
  others: list(r?.others).map(readAgent),
});

/** The token an organization's server needs in its `.env`, if it may have agents. */
export function agentsTokenFor(db: ControlDb, domain: string): string | undefined {
  return (db.raw.prepare('SELECT token FROM agent_orgs WHERE address = ?').get(`https://${domain}`) as { token: string } | undefined)?.token;
}

export function addAgents(app: FastifyInstance, db: ControlDb, auth: Auth, deps: { publicUrl: string; restart: Upgrader; tenant: (domain: string) => TenantRow | undefined }): { view(): AgentsView } {
  const { guard } = auth;
  const setting = (key: string) => (db.raw.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined)?.value ?? null;
  const put = (key: string, value: string) => db.raw.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT DO UPDATE SET value = excluded.value').run(key, value);
  const drop = (key: string) => db.raw.prepare('DELETE FROM settings WHERE key = ?').run(key);
  const orgs = () => db.raw.prepare('SELECT * FROM agent_orgs ORDER BY address').all() as unknown as OrgRow[];
  const org = (address: string) => db.raw.prepare('SELECT * FROM agent_orgs WHERE address = ?').get(address) as unknown as OrgRow | undefined;
  const tenantAt = (address: string) => (address.startsWith('https://') ? deps.tenant(address.slice(8)) : undefined);
  const addressOf = (v: unknown): string => {
    try {
      const raw = String(v ?? '').trim();
      const u = new URL(raw.includes('://') ? raw : `https://${raw}`);
      if (u.protocol === 'https:' && u.hostname.includes('.')) return u.origin;
    } catch { /* said below */ }
    throw new CtlError(400, 'Give the address of the organization, such as org.example.com.');
  };

  // ── the agent server ────────────────────────────────────────────────────

  app.post('/api/v1/agent-host/code', { preHandler: guard }, async () => {
    const code = randomBytes(12).toString('base64url').replace(/^-/, 'a');
    put('agent_code', JSON.stringify({ hash: hashOf(code), until: Date.now() + CODE_MS }));
    return { code, command: `docker compose run --rm agents link ${deps.publicUrl} ${code}` };
  });

  const allowLink = limiter(10, 15 * 60_000);
  app.post<{ Body: Record<string, unknown> }>('/api/v1/agent-host/link', async (req) => {
    if (!allowLink(req.ip)) throw new CtlError(429, 'Too many tries. Wait 15 minutes.');
    const known = JSON.parse(setting('agent_code') ?? 'null') as { hash: string; until: number } | null;
    if (!known || known.until < Date.now() || !same(hashOf(String(req.body?.code)), known.hash)) throw new CtlError(401, 'That code is not valid any more. Get a new one.');
    drop('agent_code');
    drop('agent_report');
    const token = randomBytes(32).toString('base64url');
    put('agent_token', hashOf(token));
    return { token };
  });

  app.post<{ Body: unknown }>('/api/v1/agent-host/sync', async (req) => {
    const token = (req.headers.authorization ?? '').replace(/^Bearer\s+/i, '');
    const known = setting('agent_token');
    if (!known || !token || !same(hashOf(token), known)) throw new CtlError(401, 'This agent server is not connected here.');
    const report = readReport(req.body);
    put('agent_report', JSON.stringify({ at: Math.floor(Date.now() / 1000), report }));
    return {
      orgs: orgs().map((o) => {
        const there = report.orgs.find((x) => x.address === o.address);
        const off = tenantAt(o.address)?.status === 'suspended';
        return {
          address: o.address, slots: off ? 0 : o.slots, mostRunCents: o.most_run_cents, mostMonthCents: o.most_month_cents,
          ...(there?.mark === markOf(o.token) ? {} : { token: o.token }),
        };
      }),
    };
  });

  app.delete('/api/v1/agent-host', { preHandler: guard }, async () => {
    for (const k of ['agent_token', 'agent_code', 'agent_report']) drop(k);
    return { ok: true };
  });

  // ── what an organization may have ───────────────────────────────────────

  /** Gives its server the token. For one hosted here that is a restart, which takes a few seconds. */
  const place = async (address: string): Promise<{ address: string; line: string | null }> => {
    const o = org(address)!;
    const t = tenantAt(address);
    if (!t) {
      const line = o.placed ? null : `COACTOS_AGENTS_TOKEN=${o.token}`;
      db.raw.prepare('UPDATE agent_orgs SET placed = 1 WHERE address = ?').run(address);
      return { address, line };
    }
    if (!o.placed && t.status !== 'suspended') {
      try {
        await deps.restart(t, t.version);
      } catch (err) {
        console.error('[control] agents token not placed:', err);
        throw new CtlError(502, 'The limits are saved, but the organization’s server could not be restarted, so its app does not offer agents yet. Try again.');
      }
      db.raw.prepare('UPDATE agent_orgs SET placed = 1 WHERE address = ? AND token = ?').run(address, o.token);
    }
    return { address, line: null };
  };

  app.put<{ Body: Record<string, unknown> }>('/api/v1/agent-orgs', { preHandler: guard }, async (req) => {
    const address = addressOf(req.body?.address);
    const { slots, mostRunCents, mostMonthCents } = req.body as Record<string, number>;
    if (![slots, mostRunCents, mostMonthCents].every((n) => Number.isInteger(n)) || slots < 0 || slots > 999) throw new CtlError(400, 'Give the number of agents, and the amounts in dollars.');
    if (mostRunCents < 5) throw new CtlError(400, 'A run must be allowed at least $0.05.');
    if (mostMonthCents < mostRunCents || mostMonthCents > 1_000_000) throw new CtlError(400, 'The month’s amount cannot be lower than that of one run, or over $10,000.');
    db.raw.prepare(
      `INSERT INTO agent_orgs (address, slots, most_run_cents, most_month_cents, token) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT DO UPDATE SET slots = excluded.slots, most_run_cents = excluded.most_run_cents, most_month_cents = excluded.most_month_cents`,
    ).run(address, slots, mostRunCents, mostMonthCents, randomBytes(32).toString('base64url'));
    return place(address);
  });

  /** For when the token was lost before it was put in place, or may have been seen. */
  app.post<{ Body: Record<string, unknown> }>('/api/v1/agent-orgs/token', { preHandler: guard }, async (req) => {
    const address = addressOf(req.body?.address);
    if (!db.raw.prepare('UPDATE agent_orgs SET token = ?, placed = 0 WHERE address = ?').run(randomBytes(32).toString('base64url'), address).changes) throw new CtlError(404, 'That organization is not on the list.');
    return place(address);
  });

  const view = (): AgentsView => {
    const last = JSON.parse(setting('agent_report') ?? 'null') as { at: number; report: AgentReport } | null;
    const report = last?.report ?? null;
    const mine = orgs();
    return {
      server: !setting('agent_token') ? 'none' : last && Date.now() / 1000 - last.at < SILENT_S ? 'working' : 'silent',
      heardAt: last?.at ?? null, spentCents: report?.spentCents ?? 0, ceilingCents: report?.ceilingCents ?? null,
      orgs: [
        ...mine.map((o) => ({
          address: o.address, wanted: { slots: o.slots, mostRunCents: o.most_run_cents, mostMonthCents: o.most_month_cents },
          now: report?.orgs.find((x) => x.address === o.address) ?? null, unplaced: !o.placed,
        })),
        ...(report?.orgs ?? []).filter((x) => !mine.some((o) => o.address === x.address) && (!x.managed || x.agents.length > 0)).map((x) => ({ address: x.address, wanted: null, now: x, unplaced: false })),
      ],
      others: report?.others ?? [],
    };
  };
  app.get('/api/v1/agents', { preHandler: guard }, async () => view());
  return { view };
}
