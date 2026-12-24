/**
 * AI providers over plain HTTP (no SDKs): Anthropic's Messages API, OpenAI's
 * Chat Completions API, and any OpenAI-compatible server (Ollama, LM Studio,
 * vLLM, llama.cpp server, …) for local models.
 */
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';

export type ProviderKind = 'anthropic' | 'openai' | 'openai-compatible';
export const PROVIDER_KINDS: readonly ProviderKind[] = ['anthropic', 'openai', 'openai-compatible'];

export const DEFAULT_MODELS: Record<ProviderKind, string | null> = {
  anthropic: 'claude-sonnet-5',
  openai: null,
  'openai-compatible': null,
};
const DEFAULT_BASE: Record<ProviderKind, string | null> = {
  anthropic: 'https://api.anthropic.com',
  openai: 'https://api.openai.com/v1',
  'openai-compatible': null,
};

export interface ProviderConfig {
  kind: ProviderKind;
  model: string;
  baseUrl: string | null;
  apiKey: string | null;
}

export interface ChatMessage { role: 'user' | 'assistant'; content: string }

export interface CompletionRequest {
  system: string;
  /** A single request … */
  prompt?: string;
  /** … or a conversation (ending with the user's turn). */
  messages?: ChatMessage[];
  maxTokens: number;
  /** Ask for a JSON object (JSON mode on OpenAI-style servers; the prompt asks for it everywhere). */
  json?: boolean;
}

export interface CompletionResult {
  text: string;
  inputTokens: number;
  outputTokens: number;
}

export class ProviderError extends Error {
  readonly status: number | null;
  constructor(message: string, status: number | null = null) {
    super(message);
    this.status = status;
  }
}

/** Local models can be slow on modest hardware. */
const TIMEOUT_MS = 180_000;

export async function complete(p: ProviderConfig, req: CompletionRequest, timeoutMs = TIMEOUT_MS): Promise<CompletionResult> {
  const base = (p.baseUrl || DEFAULT_BASE[p.kind] || '').replace(/\/+$/, '');
  if (!base) throw new ProviderError('No server address set for this provider.');
  await refuseLinkLocal(base);
  const signal = AbortSignal.timeout(timeoutMs);
  const messages: ChatMessage[] = req.messages ?? [{ role: 'user', content: req.prompt ?? '' }];
  let res: Response;
  try {
    if (p.kind === 'anthropic') {
      res = await fetch(`${base}/v1/messages`, {
        method: 'POST', signal, redirect: 'error',
        headers: { 'content-type': 'application/json', 'anthropic-version': '2023-06-01', ...(p.apiKey ? { 'x-api-key': p.apiKey } : {}) },
        body: JSON.stringify({ model: p.model, max_tokens: req.maxTokens, system: req.system, messages }),
      });
    } else {
      const send = (jsonMode: boolean) => fetch(`${base}/chat/completions`, {
        method: 'POST', signal, redirect: 'error',
        headers: { 'content-type': 'application/json', ...(p.apiKey ? { authorization: `Bearer ${p.apiKey}` } : {}) },
        body: JSON.stringify({
          model: p.model, max_tokens: req.maxTokens,
          messages: [{ role: 'system', content: req.system }, ...messages],
          ...(jsonMode ? { response_format: { type: 'json_object' } } : {}),
        }),
      });
      res = await send(Boolean(req.json));
      // Some compatible servers do not support JSON mode: ask again without it.
      if (req.json && res.status === 400) res = await send(false);
    }
  } catch (err) {
    const e = err as Error;
    throw new ProviderError(e.name === 'TimeoutError' ? 'The provider did not answer in time.' : `Could not reach the provider (${e.message}).`);
  }
  const raw = await res.text();
  let body: any = null;
  try { body = JSON.parse(raw); } catch { /* reported below */ }
  if (!res.ok) {
    const msg = body?.error?.message ?? body?.error ?? raw.slice(0, 200);
    throw new ProviderError(`The provider refused (${res.status}): ${String(msg).slice(0, 300)}`, res.status);
  }
  if (!body) throw new ProviderError('The provider sent an answer that is not JSON.');
  if (p.kind === 'anthropic') {
    const text = (body.content ?? []).filter((c: { type: string }) => c.type === 'text').map((c: { text: string }) => c.text).join('');
    return { text, inputTokens: body.usage?.input_tokens ?? 0, outputTokens: body.usage?.output_tokens ?? 0 };
  }
  return {
    text: body.choices?.[0]?.message?.content ?? '',
    inputTokens: body.usage?.prompt_tokens ?? 0, outputTokens: body.usage?.completion_tokens ?? 0,
  };
}

/**
 * Providers may be local (loopback, private networks: e.g. Ollama next to the
 * instance), but never link-local addresses such as cloud metadata services
 * (169.254.169.254), which an admin-set address must not be able to reach.
 */
export async function refuseLinkLocal(base: string): Promise<void> {
  const host = new URL(base).hostname.replace(/^\[|\]$/g, '');
  const addresses = isIP(host) ? [host] : (await lookup(host, { all: true }).catch(() => [])).map((a) => a.address);
  for (const a of addresses) {
    const v4 = a.startsWith('::ffff:') ? a.slice(7) : a;
    if (/^169\.254\./.test(v4) || /^fe[89ab][0-9a-f]:/i.test(a) || v4 === '0.0.0.0' || a === '::') {
      throw new ProviderError('That address is not allowed for an AI provider.');
    }
  }
}

/** The first JSON object in a model's answer (models sometimes wrap it in prose or a code fence). */
export function extractJson(text: string): Record<string, unknown> {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) throw new ProviderError('The AI answer did not contain the expected JSON.');
  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch {
    throw new ProviderError('The AI answer could not be read as JSON.');
  }
}

// ── API keys at rest ───────────────────────────────────────────────────────

/** AES-256-GCM with a key derived from the instance's session secret. */
export class KeyBox {
  readonly #key: Buffer;

  constructor(instanceSecret: string, use = 'coactos ai provider api keys v1') {
    this.#key = Buffer.from(hkdfSync('sha256', instanceSecret, 'coactos', use, 32));
  }

  seal(plain: string): string {
    const iv = randomBytes(12);
    const c = createCipheriv('aes-256-gcm', this.#key, iv);
    const ct = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
    return ['v1', iv.toString('base64url'), c.getAuthTag().toString('base64url'), ct.toString('base64url')].join(':');
  }

  open(sealed: string): string {
    const [v, iv, tag, ct] = sealed.split(':');
    if (v !== 'v1') throw new Error('unknown key format');
    const d = createDecipheriv('aes-256-gcm', this.#key, Buffer.from(iv, 'base64url'));
    d.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([d.update(Buffer.from(ct, 'base64url')), d.final()]).toString('utf8');
  }
}
