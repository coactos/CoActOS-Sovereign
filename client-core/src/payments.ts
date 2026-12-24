/**
 * Payments. Members pay each other through links to services they already use, kept as
 * details of the profile they show in an organization. Organizations receive money in
 * their own Stripe account or through their own link. CoActOS never holds money and
 * never sees card or bank details.
 */
import type { SharedProfileDetail } from './profiles.js';

export type PaymentPeriod = 'one_time' | 'monthly' | 'annually';
export type PaymentState =
  | 'requested' | 'sent' | 'received' | 'declined'
  | 'pending' | 'processing' | 'paid' | 'failed' | 'expired' | 'refunded' | 'cancelled';

/** Currencies with two decimals, which is what the whole app counts in. */
export const PAYMENT_CURRENCIES = ['USD', 'EUR', 'GBP', 'CAD', 'AUD', 'NZD', 'CHF', 'SEK', 'NOK', 'DKK', 'PLN', 'MXN', 'BRL', 'SGD', 'HKD', 'ZAR', 'INR'] as const;

export interface PaymentPerson { did: string; displayName: string }
export interface PaymentItem {
  id: string; kind: 'donation' | 'fee'; name: string; description: string;
  /** Null: the payer chooses (donations only). */
  amountMinor: number | null;
  currency: string; period: PaymentPeriod; archived: boolean;
}
export interface Payment {
  id: string; kind: 'reimbursement' | 'donation' | 'fee';
  itemId: string | null; itemName: string | null;
  payer: PaymentPerson;
  /** Null: the organization. */
  payee: PaymentPerson | null;
  amountMinor: number; refundedMinor: number; currency: string; reason: string;
  state: PaymentState; provider: 'stripe' | 'link' | 'manual' | null;
  /** Made with a Stripe test key: no real money. */
  test: boolean;
  /** For a fee that repeats: whether it goes on. */
  renewal: 'on' | 'ending' | 'ended' | null;
  paidAt: string | null; coversUntil: string | null; createdAt: string;
}
export interface PaymentsOverview {
  /** Members may pay each other. */
  members: boolean;
  /** How the organization takes money now; null when it does not. */
  org: 'stripe' | 'link' | null;
  test: boolean;
  currency: string;
  items: PaymentItem[];
  /** Everything you paid, were asked for, or asked for. */
  mine: Payment[];
  canManage: boolean;
}
export interface PaymentConfirmation { by: string; at: string }
export interface PaymentSettings {
  members: { enabled: boolean };
  stripe: { enabled: boolean; hasKey: boolean; keyHint: string | null; test: boolean; confirmed: PaymentConfirmation | null; /** Fees that still renew in this Stripe account. */ renewing: number };
  link: { enabled: boolean; url: string | null; confirmed: PaymentConfirmation | null };
  currency: string;
  /** Finances already counts in this currency, so payments must too. */
  currencyFixed: boolean;
  items: PaymentItem[];
}
export interface NewPaymentItem { kind: 'donation' | 'fee'; name: string; description?: string; amountMinor?: number | null; currency?: string; period?: PaymentPeriod }
export interface FeeStanding extends PaymentPerson { standing: 'paid' | 'behind' | 'never'; coversUntil: string | null }

// ── a member's own payment links ───────────────────────────────────────────

export interface PayLink { service: string; url: string; /** Where it really goes. */ host: string }
export const PAY_SERVICES: ReadonlyArray<{ name: string; hosts: readonly string[]; example: string; /** From what people call their account there. */ from?: (name: string) => string | null }> = [
  { name: 'Venmo', hosts: ['venmo.com'], example: '@your-name', from: (n) => (/^@?[A-Za-z0-9_-]{2,40}$/.test(n) ? `https://venmo.com/u/${n.replace(/^@/, '')}` : null) },
  { name: 'PayPal', hosts: ['paypal.me', 'paypal.com'], example: 'https://paypal.me/yourname' },
  { name: 'Cash App', hosts: ['cash.app'], example: '$yourname', from: (n) => (/^\$[A-Za-z0-9_-]{1,30}$/.test(n) ? `https://cash.app/${n}` : null) },
];
const PREFIX = 'Pay with ';
export const isPayDetail = (d: Pick<SharedProfileDetail, 'key'>): boolean => d.key.startsWith(PREFIX);
export const payDetailKey = (service: string): string => PREFIX + service.trim();

/** A secure web address with nothing hidden in it, or null. */
export function secureUrl(v: string): URL | null {
  const s = v.trim();
  if (s.length > 2000 || /[\s\\\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/.test(s)) return null;
  let u: URL;
  try { u = new URL(s); } catch { return null; }
  return u.protocol === 'https:' && !u.username && !u.password && u.hostname.includes('.') ? u : null;
}

/** The link for what someone typed; a known service's link must really lead to that service. */
export function payLink(service: string, typed: string): PayLink | null {
  const known = PAY_SERVICES.find((s) => s.name.toLowerCase() === service.trim().toLowerCase());
  const u = secureUrl(known?.from?.(typed.trim()) ?? typed);
  if (!u) return null;
  const host = u.hostname.replace(/^www\./, '');
  if (known && !known.hosts.some((h) => host === h || host.endsWith(`.${h}`))) return null;
  return { service: known?.name ?? service.trim(), url: u.href, host };
}

/** The usable payment links among a profile's details. */
export const payLinks = (details: readonly SharedProfileDetail[]): PayLink[] =>
  details.filter(isPayDetail).map((d) => payLink(d.key.slice(PREFIX.length), d.value)).filter((l): l is PayLink => l !== null);

// ── money and time ─────────────────────────────────────────────────────────

export const formatMoney = (minor: number, currency: string): string =>
  new Intl.NumberFormat(undefined, { style: 'currency', currency }).format(minor / 100);

/** "1,234.56" or "1234,56" in minor units; null unless it is a clear, positive amount. */
export function parseAmount(v: string): number | null {
  const s = v.replace(/[\s$€£]/g, '');
  const m = /^(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?$/.exec(s) ?? /^(\d{1,3}(?:\.\d{3})+|\d+)(?:,(\d{1,2}))?$/.exec(s);
  if (!m) return null;
  const n = Number(m[1].replace(/[.,]/g, '')) * 100 + Number((m[2] ?? '').padEnd(2, '0'));
  return n > 0 && n <= 99_999_999 ? n : null;
}

/** One period later, on the same day of the month where there is one. */
export function periodAfter(from: Date, period: PaymentPeriod): Date | null {
  if (period === 'one_time') return null;
  const d = new Date(from);
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + (period === 'monthly' ? 1 : 12));
  d.setUTCDate(Math.min(day, new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate()));
  return d;
}
