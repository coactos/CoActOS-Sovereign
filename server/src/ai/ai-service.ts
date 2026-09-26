/**
 * The optional AI assistant's provider layer (plan §8).
 *
 * - Organization admins set up providers (Anthropic, OpenAI, or any
 *   OpenAI-compatible server such as a local Ollama) in the order they are
 *   tried; if one fails the next is used.
 * - API keys are encrypted at rest and never sent back to any client (only
 *   whether a key is set and its last four characters).
 * - Every call is metered (who, what for, which provider and model, tokens,
 *   time, success) so admins can see use and cost.
 * - With no provider set up, AI features are simply unavailable; everything
 *   else works the same.
 */
import { randomBytes } from 'node:crypto';
import type { Db } from '../db/pg.js';
import { IdentityError } from '../identity/member-identity.js';
import type { AuthedMember } from '../identity/member-service.js';
import {
  DEFAULT_MODELS, KeyBox, PROVIDER_KINDS, ProviderError, complete, extractJson,
  type CompletionRequest, type ProviderConfig, type ProviderKind,
} from './providers.js';

const newId = () => randomBytes(9).toString('base64url');
/** Per person, per hour. */
const HOURLY_LIMIT = 100;

export interface AiAnswer<T> {
  result: T;
  providerKind: ProviderKind;
  model: string;
}

export class AiService {
  readonly #db: Db;
  readonly #box: KeyBox;

  constructor(deps: { db: Db; instanceSecret: string }) {
    this.#db = deps.db;
    this.#box = new KeyBox(deps.instanceSecret);
  }

  async enabled(): Promise<boolean> {
    return Boolean((await this.#db.query('SELECT 1 FROM app.ai_providers WHERE enabled LIMIT 1')).rowCount);
  }

  // ── settings (organization admins) ──────────────────────────────────────

  async providers(m: AuthedMember) {
    admin(m);
    const rows = (await this.#db.query('SELECT * FROM app.ai_providers ORDER BY position')).rows;
    return {
      providers: rows.map((r) => ({
        id: r.id as string, kind: r.kind as ProviderKind, label: r.label as string, model: r.model as string, baseUrl: r.base_url as string | null,
        enabled: r.enabled as boolean, hasKey: Boolean(r.api_key_enc), keyHint: r.api_key_enc ? `…${this.#box.open(r.api_key_enc).slice(-4)}` : null,
      })),
      defaults: DEFAULT_MODELS,
    };
  }

  async addProvider(m: AuthedMember, body: Record<string, unknown>) {
    admin(m);
    const kind = body.kind as ProviderKind;
    if (!PROVIDER_KINDS.includes(kind)) throw new IdentityError(`kind must be one of ${PROVIDER_KINDS.join(', ')}`);
    const model = str(body.model, 'model', 120) || DEFAULT_MODELS[kind];
    if (!model) throw new IdentityError('Name the model to use (e.g. llama3.1 for Ollama).');
    const baseUrl = url(body.baseUrl);
    if (kind === 'openai-compatible' && !baseUrl) throw new IdentityError('Give the server address, e.g. http://localhost:11434/v1 for Ollama.');
    const apiKey = str(body.apiKey, 'apiKey', 500);
    if ((kind === 'anthropic' || kind === 'openai') && !apiKey && !baseUrl) throw new IdentityError('An API key is needed for this provider.');
    const pos = (await this.#db.query('SELECT coalesce(max(position), -1) + 1 AS p FROM app.ai_providers')).rows[0].p;
    await this.#db.query(
      'INSERT INTO app.ai_providers (id, position, kind, label, model, base_url, api_key_enc, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)',
      [newId(), pos, kind, str(body.label, 'label', 80), model, baseUrl, apiKey ? this.#box.seal(apiKey) : null, m.identityUuid],
    );
    return this.providers(m);
  }

  async updateProvider(m: AuthedMember, id: string, body: Record<string, unknown>) {
    admin(m);
    const r = await this.#row(id);
    if (body.move === 'up' || body.move === 'down') {
      const other = (await this.#db.query(
        `SELECT id, position FROM app.ai_providers WHERE position ${body.move === 'up' ? '<' : '>'} $1 ORDER BY position ${body.move === 'up' ? 'DESC' : 'ASC'} LIMIT 1`,
        [r.position],
      )).rows[0];
      if (other) {
        await this.#db.query('UPDATE app.ai_providers SET position = $2 WHERE id = $1', [id, other.position]);
        await this.#db.query('UPDATE app.ai_providers SET position = $2 WHERE id = $1', [other.id, r.position]);
      }
    }
    const apiKey = body.apiKey === undefined ? undefined : str(body.apiKey, 'apiKey', 500);
    await this.#db.query(
      'UPDATE app.ai_providers SET enabled = $2, model = $3, label = $4, base_url = $5, api_key_enc = $6 WHERE id = $1',
      [
        id,
        body.enabled === undefined ? r.enabled : body.enabled === true,
        body.model === undefined ? r.model : str(body.model, 'model', 120) || r.model,
        body.label === undefined ? r.label : str(body.label, 'label', 80),
        body.baseUrl === undefined ? r.base_url : url(body.baseUrl),
        apiKey === undefined ? r.api_key_enc : apiKey ? this.#box.seal(apiKey) : null,
      ],
    );
    return this.providers(m);
  }

  async removeProvider(m: AuthedMember, id: string) {
    admin(m);
    await this.#row(id);
    await this.#db.query('DELETE FROM app.ai_providers WHERE id = $1', [id]);
    return this.providers(m);
  }

  /** Try one provider with a tiny request. */
  async testProvider(m: AuthedMember, id: string) {
    admin(m);
    const r = await this.#row(id);
    const t0 = Date.now();
    try {
      const out = await this.#call(m, 'test', null, r, { system: 'You are a connection test.', prompt: 'Reply with the single word OK.', maxTokens: 20 });
      return { ok: true, reply: out.text.trim().slice(0, 100), ms: Date.now() - t0 };
    } catch (err) {
      return { ok: false, error: (err as Error).message, ms: Date.now() - t0 };
    }
  }

  async usage(m: AuthedMember) {
    admin(m);
    const byMonth = (await this.#db.query(
      `SELECT to_char(date_trunc('month', created_at), 'YYYY-MM') AS month, provider_kind, model,
              count(*)::int AS calls, count(*) FILTER (WHERE NOT ok)::int AS failed,
              sum(input_tokens)::int AS input_tokens, sum(output_tokens)::int AS output_tokens
         FROM app.ai_usage GROUP BY 1, 2, 3 ORDER BY 1 DESC, 2, 3 LIMIT 60`,
    )).rows;
    const byFeature = (await this.#db.query(
      `SELECT feature, count(*)::int AS calls, sum(input_tokens + output_tokens)::int AS tokens
         FROM app.ai_usage WHERE created_at > now() - interval '30 days' GROUP BY 1 ORDER BY 2 DESC`,
    )).rows;
    return {
      byMonth: byMonth.map((r) => ({ month: r.month, providerKind: r.provider_kind, model: r.model, calls: r.calls, failed: r.failed, inputTokens: r.input_tokens, outputTokens: r.output_tokens })),
      last30Days: byFeature.map((r) => ({ feature: r.feature, calls: r.calls, tokens: r.tokens })),
    };
  }

  // ── asking ──────────────────────────────────────────────────────────────

  /** Ask for a JSON answer, trying each enabled provider in order. */
  async json(m: AuthedMember, feature: string, subjectId: string | null, req: CompletionRequest): Promise<AiAnswer<Record<string, unknown>>> {
    const a = await this.#ask(m, feature, subjectId, { ...req, json: true }, extractJson);
    return a;
  }

  /** Ask for a plain-text answer (a conversation turn), trying each enabled provider in order. */
  async text(m: AuthedMember, feature: string, subjectId: string | null, req: CompletionRequest): Promise<AiAnswer<string> & { inputTokens: number; outputTokens: number }> {
    return this.#ask(m, feature, subjectId, req, (t) => t.trim());
  }

  async #ask<T>(m: AuthedMember, feature: string, subjectId: string | null, req: CompletionRequest, parse: (text: string) => T) {
    const providers = (await this.#db.query('SELECT * FROM app.ai_providers WHERE enabled ORDER BY position')).rows;
    if (!providers.length) throw new IdentityError('The AI assistant is not set up on this instance.', 409);
    const recent = (await this.#db.query(
      "SELECT count(*)::int AS n FROM app.ai_usage WHERE identity_uuid = $1 AND created_at > now() - interval '1 hour'", [m.identityUuid],
    )).rows[0].n;
    if (recent >= HOURLY_LIMIT) throw new IdentityError('You have asked the assistant a lot this hour; try again later.', 429);
    const errors: string[] = [];
    for (const p of providers) {
      try {
        const out = await this.#call(m, feature, subjectId, p, req);
        return { result: parse(out.text), providerKind: p.kind as ProviderKind, model: p.model as string, inputTokens: out.inputTokens, outputTokens: out.outputTokens };
      } catch (err) {
        errors.push(`${p.label || p.kind}: ${(err as Error).message}`);
      }
    }
    throw new IdentityError(`The AI assistant is unavailable right now. ${errors.join(' · ')}`, 502);
  }

  async #call(m: AuthedMember, feature: string, subjectId: string | null, r: Record<string, any>, req: CompletionRequest) {
    const config: ProviderConfig = { kind: r.kind, model: r.model, baseUrl: r.base_url, apiKey: r.api_key_enc ? this.#box.open(r.api_key_enc) : null };
    const t0 = Date.now();
    try {
      const out = await complete(config, req);
      if (!out.text.trim()) throw new ProviderError('The provider sent an empty answer.');
      await this.#meter(m, feature, subjectId, r, true, null, Date.now() - t0, out.inputTokens, out.outputTokens);
      return out;
    } catch (err) {
      await this.#meter(m, feature, subjectId, r, false, (err as Error).message.slice(0, 500), Date.now() - t0, 0, 0);
      throw err;
    }
  }

  async #meter(m: AuthedMember, feature: string, subjectId: string | null, r: Record<string, any>, ok: boolean, error: string | null, ms: number, inTok: number, outTok: number) {
    await this.#db.query(
      `INSERT INTO app.ai_usage (identity_uuid, feature, subject_id, provider_id, provider_kind, model, input_tokens, output_tokens, ok, error, duration_ms)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
      [m.identityUuid, feature, subjectId, r.id, r.kind, r.model, inTok, outTok, ok, error, ms],
    );
  }

  async #row(id: string) {
    const r = (await this.#db.query('SELECT * FROM app.ai_providers WHERE id = $1', [id])).rows[0];
    if (!r) throw new IdentityError('No such provider.', 404);
    return r;
  }
}

function admin(m: AuthedMember) {
  if (!m.isOrgAdmin) throw new IdentityError('Only organization admins can set up the AI assistant.', 403);
}

function str(v: unknown, field: string, max: number): string {
  if (v === undefined || v === null) return '';
  if (typeof v !== 'string') throw new IdentityError(`${field} must be text`);
  const s = v.trim();
  if (s.length > max) throw new IdentityError(`${field} is too long`);
  return s;
}

function url(v: unknown): string | null {
  const s = str(v, 'baseUrl', 300);
  if (!s) return null;
  let u: URL;
  try { u = new URL(s); } catch { throw new IdentityError('baseUrl must be an http(s) address'); }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new IdentityError('baseUrl must be an http(s) address');
  if (u.username || u.password) throw new IdentityError('Put credentials in the API key, not the address.');
  return s.replace(/\/+$/, '');
}
