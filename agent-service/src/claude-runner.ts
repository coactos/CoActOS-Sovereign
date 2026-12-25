/**
 * Runs agents in Claude Managed Agents: Anthropic runs the model and its tools, one session for
 * each run. The session's own budget is the hard limit on what a run can cost.
 *
 * An agent there has its CoActOS tools and, if allowed, web search and web pages. It gets no
 * shell and no files, so nothing it reads can make it run a program. It never sees its sign-in:
 * that is kept in a vault, which adds it to requests for the agent door only.
 */
import Anthropic from '@anthropic-ai/sdk';
import type { Access, Job, Progress, Runner } from './runner.js';

const DOOR = 'coactos';
const RUN = 'coactos_run';
/** How far back `find` looks. A run is looked for within minutes of its start. */
const LOOK_BACK_MS = 24 * 3_600_000;

/** Remembers the ids of what was made once at Anthropic. */
export interface Notes { get(key: string): string | null; set(key: string, value: string): void }

export class ClaudeRunner implements Runner {
  readonly #api: Anthropic;
  readonly #notes: Notes;

  constructor(notes: Notes, api = new Anthropic({ timeout: 60_000 })) {
    this.#notes = notes;
    this.#api = api;
  }

  /** Fails if the sign-in at Anthropic does not work. Costs nothing. */
  async reach(): Promise<void> {
    await this.#api.beta.agents.list({ limit: 1 });
  }

  async signIn(name: string, door: string, token: string, before: Access | null): Promise<Access> {
    const vaults = this.#api.beta.vaults;
    if (before) {
      await vaults.credentials.update(before.credential, { vault_id: before.vault, auth: { type: 'static_bearer', token } });
      return before;
    }
    const vault = await vaults.create({ display_name: `CoActOS: ${name}`.slice(0, 200) });
    const credential = await vaults.credentials.create(vault.id, { display_name: 'CoActOS agent door', auth: { type: 'static_bearer', mcp_server_url: door, token } });
    return { vault: vault.id, credential: credential.id };
  }

  async start(job: Job): Promise<string> {
    const [agent, environment] = [job.existing ?? await this.#agent(), await this.#environment(job.web !== 'none')];
    const sites = job.web === 'any' || job.web === 'none' ? {} : { allowed_domains: job.web };
    const session = await this.#api.beta.sessions.create({
      agent: {
        type: 'agent_with_overrides', id: agent,
        ...(job.existing ? {} : { model: job.model, system: job.instructions || null }),
        skills: [],
        mcp_servers: [{ type: 'url', name: DOOR, url: job.door }],
        tools: [
          // The organization's own server decides on every call what the agent may do and what waits for a person.
          { type: 'mcp_toolset', mcp_server_name: DOOR, default_config: { enabled: true, permission_policy: { type: 'always_allow' } } },
          ...(job.web === 'none' ? [] : [{
            type: 'agent_toolset_20260401' as const,
            default_config: { enabled: false },
            configs: [
              { name: 'web_search' as const, enabled: true, permission_policy: { type: 'always_allow' as const }, ...sites },
              { name: 'web_fetch' as const, enabled: true, permission_policy: { type: 'always_allow' as const }, ...sites },
            ],
          }]),
        ],
      },
      environment_id: environment,
      vault_ids: [job.access.vault],
      title: `${job.name} in CoActOS`.slice(0, 200),
      metadata: { [RUN]: job.runId },
      budget: { type: 'limit', max_list_cost: { amount: String(job.limitCents), currency: 'USD' } },
      initial_events: [{ type: 'user.message', content: [{ type: 'text', text: job.message }] }],
    }, { maxRetries: 0 }); // a second try could start the work twice; `find` settles what happened
    return session.id;
  }

  async find(runId: string): Promise<string | null> {
    const since = new Date(Date.now() - LOOK_BACK_MS).toISOString();
    for await (const s of this.#api.beta.sessions.list({ 'created_at[gte]': since, include_archived: true, limit: 100 })) if (s.metadata[RUN] === runId) return s.id;
    return null;
  }

  async check(ref: string): Promise<Progress> {
    const s = await this.#api.beta.sessions.retrieve(ref).catch((err) => { if (err instanceof Anthropic.NotFoundError) return null; throw err; });
    if (!s) return { state: 'failed', cents: null, error: 'Its session was deleted at Anthropic.' };
    if (s.status === 'running' || s.status === 'rescheduling') return { state: 'working' };
    let stop: string | null = null;
    let error: string | null = null;
    for await (const e of this.#api.beta.sessions.events.list(ref, { types: ['session.status_idle', 'session.error'], order: 'desc', limit: 20 })) {
      if (e.type === 'session.status_idle') stop ??= e.stop_reason.type;
      // An error nobody got past, such as no way to its CoActOS tools: it cannot have done its work, whatever it says.
      if (e.type === 'session.error' && e.error.retry_status.type !== 'retrying') error ??= `${e.error.type}: ${e.error.message}`;
    }
    if (s.status === 'idle' && !stop) return { state: 'working' }; // it has not begun yet
    const cents = s.usage.list_cost ? Number(s.usage.list_cost.amount) : null;
    if (stop === 'budget_reached') return { state: 'limit', cents };
    if (stop === 'end_turn' && !error) return { state: 'done', cents };
    return { state: 'failed', cents, error: error ?? (stop ? `It stopped: ${stop}` : 'The session ended by itself.') };
  }

  async stop(ref: string): Promise<void> {
    await this.#api.beta.sessions.events.send(ref, { events: [{ type: 'user.interrupt' }] });
  }

  async clear(ref: string): Promise<void> {
    await gone(this.#api.beta.sessions.delete(ref));
  }

  async forget(access: Access): Promise<void> {
    await gone(this.#api.beta.vaults.delete(access.vault));
  }

  /** One agent there stands for all of them; each session says what is particular to its own. */
  async #agent(): Promise<string> {
    return this.#once('claude.agent', () => this.#api.beta.agents.create({ name: 'CoActOS hosted agent', model: 'claude-sonnet-5-6' }));
  }

  async #environment(web: boolean): Promise<string> {
    return this.#once(web ? 'claude.environment.web' : 'claude.environment', () => this.#api.beta.environments.create({
      name: web ? 'CoActOS agents with web' : 'CoActOS agents',
      config: { type: 'cloud', networking: web ? { type: 'unrestricted' } : { type: 'limited', allow_mcp_servers: true } },
    }));
  }

  async #once(key: string, make: () => PromiseLike<{ id: string }>): Promise<string> {
    const known = this.#notes.get(key);
    if (known) return known;
    const { id } = await make();
    this.#notes.set(key, id);
    return id;
  }
}

/** Deleting what is already gone is fine. */
async function gone(done: PromiseLike<unknown>): Promise<void> {
  try { await done; } catch (err) { if (!(err instanceof Anthropic.NotFoundError)) throw err; }
}
