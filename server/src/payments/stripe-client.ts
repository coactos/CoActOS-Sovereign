/** The few calls CoActOS makes to an organization's own Stripe account, over plain HTTPS. */
import { createHmac, timingSafeEqual } from 'node:crypto';

export const STRIPE_API = 'https://api.stripe.com';
/** Answers and events keep this shape whatever the account's own default is. */
const VERSION = '2026-12-16.endive';
const TOLERANCE_SECONDS = 300;

export const STRIPE_EVENTS = [
  'checkout.session.completed', 'checkout.session.async_payment_succeeded', 'checkout.session.async_payment_failed', 'checkout.session.expired',
  'invoice.paid', 'invoice.payment_failed', 'customer.subscription.updated', 'customer.subscription.deleted', 'charge.refunded',
] as const;

export class StripeError extends Error {
  readonly status?: number;
  constructor(message: string, status?: number) { super(message); this.status = status; }
}

type Params = { [key: string]: string | number | boolean | undefined | Params | Array<string | Params> };

/** Nested values the way Stripe reads them: a[b][0]=c. */
export function formBody(params: Params): URLSearchParams {
  const out = new URLSearchParams();
  const add = (key: string, v: unknown): void => {
    if (v === undefined) return;
    if (v !== null && typeof v === 'object') for (const [k, x] of Object.entries(v)) add(`${key}[${k}]`, x);
    else out.append(key, String(v));
  };
  for (const [k, v] of Object.entries(params)) add(k, v);
  return out;
}

export class StripeClient {
  readonly #key: string;
  readonly #base: string;
  constructor(key: string, base: string = STRIPE_API) { this.#key = key; this.#base = base; }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- Stripe's own objects; each use checks what it needs
  async call(method: 'GET' | 'POST' | 'DELETE', path: string, params: Params = {}, idempotencyKey?: string): Promise<any> {
    const body = formBody(params);
    let res: Response;
    try {
      res = await fetch(`${this.#base}/v1/${path}${method === 'GET' && body.size ? `?${body}` : ''}`, {
        method, redirect: 'error', signal: AbortSignal.timeout(20_000),
        headers: {
          authorization: `Bearer ${this.#key}`, 'stripe-version': VERSION,
          ...(method === 'POST' ? { 'content-type': 'application/x-www-form-urlencoded' } : {}),
          ...(idempotencyKey ? { 'idempotency-key': idempotencyKey } : {}),
        },
        ...(method === 'POST' ? { body: body.toString() } : {}),
      });
    } catch {
      throw new StripeError('Stripe could not be reached.');
    }
    const answer = await res.json().catch(() => null) as { error?: { message?: string } } | null;
    if (!res.ok) throw new StripeError(String(answer?.error?.message ?? `Stripe answered ${res.status}.`).slice(0, 300), res.status);
    if (!answer) throw new StripeError('Stripe sent an answer that could not be read.');
    return answer;
  }
}

/** Is this really from Stripe, about this account, and recent? `raw` is the body exactly as it arrived. */
export function signedByStripe(raw: Buffer, header: unknown, secret: string, now = Date.now()): boolean {
  if (typeof header !== 'string' || header.length > 4000) return false;
  const parts = header.split(',').map((p) => [p.slice(0, p.indexOf('=')).trim(), p.slice(p.indexOf('=') + 1)]);
  const t = parts.find(([k]) => k === 't')?.[1] ?? '';
  if (!/^\d{1,12}$/.test(t) || Math.abs(now / 1000 - Number(t)) > TOLERANCE_SECONDS) return false;
  const want = createHmac('sha256', secret).update(`${t}.`).update(raw).digest();
  return parts.some(([k, v]) => {
    if (k !== 'v1' || !/^[0-9a-f]{64}$/i.test(v)) return false;
    return timingSafeEqual(Buffer.from(v, 'hex'), want);
  });
}
