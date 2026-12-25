/**
 * Stands in for Claude Managed Agents: the same addresses and answers, as far as the service uses
 * them, and a scripted "AI" that uses the agent door over HTTP with the sign-in from the vault.
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

type Use = (tool: string, args?: Record<string, unknown>) => Promise<Record<string, any>>;
export type Outcome = { stop?: string; cents?: number; error?: { type: string; message: string } };
export type Script = (use: Use, session: any) => Promise<Outcome | void>;

export class FakeAnthropic {
  readonly sessions = new Map<string, any>();
  readonly vaults = new Map<string, { token: string; url: string }>();
  readonly made: Record<string, any[]> = { agents: [], environments: [] };
  readonly deleted: string[] = [];
  tokens: string[] = [];
  script: Script = async () => {};
  /** Answer the next session with this instead. `lose`: start it, but break the connection. */
  next: number | 'lose' | null = null;
  #server!: Server;
  #n = 0;

  get url(): string { return `http://127.0.0.1:${(this.#server.address() as AddressInfo).port}`; }

  async start(): Promise<this> {
    this.#server = createServer((req, res) => {
      let text = '';
      req.on('data', (d) => { text += d; });
      req.on('end', () => {
        const url = new URL(req.url!, 'http://x');
        const out = this.#answer(req.method!, url.pathname, text ? JSON.parse(text) : {}, url.searchParams);
        if (out === 'lose') return void req.socket.destroy();
        const [status, body] = out ?? [404, { type: 'error', error: { type: 'not_found_error', message: `no ${req.method} ${url.pathname}` } }];
        res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
      });
    });
    await new Promise<void>((r) => this.#server.listen(0, '127.0.0.1', r));
    return this;
  }

  async close(): Promise<void> { this.#server.closeAllConnections(); await new Promise((r) => this.#server.close(r)); }

  /** Wait until every session has finished its script. */
  async settled(): Promise<void> { await Promise.all([...this.sessions.values()].map((s) => s.work)); }

  #id(kind: string) { return `${kind}_${++this.#n}`; }

  #answer(method: string, path: string, body: any, query: URLSearchParams): [number, unknown] | 'lose' | null {
    const [, , kind, id, sub, subId] = path.split('/');
    if (method === 'POST' && (kind === 'agents' || kind === 'environments') && !id) {
      const made = { ...body, id: this.#id(kind) };
      this.made[kind].push(made);
      return [200, made];
    }
    if (method === 'GET' && kind === 'agents' && !id) return [200, { data: [], next_page: null }];
    if (kind === 'vaults') {
      if (method === 'POST' && !id) return [200, { id: this.#id('vlt') }];
      if (method === 'POST' && sub === 'credentials') {
        this.vaults.set(id, { url: body.auth.mcp_server_url ?? this.vaults.get(id)?.url, token: body.auth.token });
        this.tokens.push(body.auth.token);
        return [200, { id: subId ?? this.#id('vcrd') }];
      }
      if (method === 'DELETE') { this.vaults.delete(id); this.deleted.push(id); return [200, { id, type: 'vault_deleted' }]; }
    }
    if (kind === 'sessions') {
      if (method === 'GET' && !id) return [200, { data: [...this.sessions.values()].map((s) => s.shown), next_page: null, prev_page: null }];
      if (method === 'POST' && !id) {
        const next = this.next;
        this.next = null;
        if (typeof next === 'number') return [next, { type: 'error', error: { type: 'some_error', message: 'Not today.' } }];
        const s = this.#begin(body);
        return next === 'lose' ? 'lose' : [200, s.shown];
      }
      const s = this.sessions.get(id);
      if (!s) return null;
      if (method === 'DELETE') { this.sessions.delete(id); this.deleted.push(id); return [200, { id, type: 'session_deleted' }]; }
      if (method === 'GET' && !sub) return [200, s.shown];
      if (method === 'GET' && sub === 'events') return [200, { data: [...s.events].filter((e) => query.getAll('types[]').concat(query.getAll('types')).includes(e.type)).reverse(), next_page: null }];
      if (method === 'POST' && sub === 'events') {
        s.interrupted = body.events.some((e: any) => e.type === 'user.interrupt');
        if (s.interrupted) this.#finish(s, { stop: 'end_turn', cents: 7 });
        return [200, { data: [] }];
      }
    }
    return null;
  }

  #begin(body: any) {
    const id = this.#id('sesn');
    const s: any = { asked: body, events: [], shown: { id, status: 'running', metadata: body.metadata, budget: body.budget, usage: { list_cost: { amount: '0', currency: 'USD' } } } };
    this.sessions.set(id, s);
    const use: Use = async (tool, args = {}) => {
      const { url, token } = this.vaults.get(body.vault_ids[0])!;
      const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: tool, arguments: args } }) });
      const a = await r.json() as any;
      if (!a.result || a.result.isError) throw new Error(a.error?.message ?? a.result.structuredContent.error);
      return a.result.structuredContent;
    };
    s.work = this.script(use, s).then((o) => { if (s.shown.status === 'running') this.#finish(s, o ?? {}); }, (err) => this.#finish(s, { error: { type: 'mcp_connection_failed_error', message: err.message } }));
    return s;
  }

  #finish(s: any, o: Outcome) {
    if (o.error) s.events.push({ type: 'session.error', error: { ...o.error, retry_status: { type: 'exhausted' } } });
    s.events.push({ type: 'session.status_idle', stop_reason: { type: o.stop ?? 'end_turn' } });
    s.shown = { ...s.shown, status: 'idle', usage: { list_cost: { amount: String(o.cents ?? 12), currency: 'USD' } } };
  }
}
