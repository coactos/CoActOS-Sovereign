/**
 * Payments (docs: the payments design). CoActOS never holds money, takes no cut and
 * never sees card or bank details.
 *
 * - Members pay each other through links in their own profiles. The payment happens
 *   elsewhere, so a reimbursement is only what its two people say about it.
 * - Organizations receive donations and membership fees in their own Stripe account.
 *   A payment counts only when Stripe says so: in a signed event, or in Stripe's own
 *   answer when asked. Coming back from the payment page proves nothing.
 * - Or through their own link; those are recorded by hand.
 *
 * Everything is off until someone who may manage payments switches it on. A payment is
 * shown to its payer, its payee and those who manage payments; Finances gets the amount
 * without a name. An unpaid fee never limits what a member can do.
 */
import { randomBytes } from 'node:crypto';
import {
  PAYMENT_CURRENCIES, periodAfter, secureUrl,
  type FeeStanding, type Payment, type PaymentItem, type PaymentPeriod, type PaymentSettings, type PaymentsOverview,
} from '@coactos/client-core/payments';
import { KeyBox } from '../ai/providers.js';
import type { Db } from '../db/sqlite.js';
import type { GovernanceService } from '../governance/governance-service.js';
import { IdentityError } from '../identity/member-identity.js';
import type { AuthedMember } from '../identity/member-service.js';
import type { NotificationService } from '../notifications/notification-service.js';
import { STRIPE_API, STRIPE_EVENTS, StripeClient, StripeError, signedByStripe } from './stripe-client.js';

const newId = () => randomBytes(12).toString('base64url');
const DAY = 86_400_000;
/** Stripe may take a few days to collect a renewal; nobody is behind meanwhile. */
const GRACE_DAYS = 3;
const MAX_MINOR = 99_999_999;
const PAGE = 100;

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- rows as the database returns them, objects as Stripe sends them
type Row = Record<string, any>;

const VIEW = `SELECT p.*, i.name AS item_name, a.did AS payer_did, a.display_name AS payer_name, b.did AS payee_did, b.display_name AS payee_name
  FROM app.payments p LEFT JOIN app.payment_items i ON i.id = p.item_id
  JOIN app.members a ON a.identity_uuid = p.payer LEFT JOIN app.members b ON b.identity_uuid = p.payee`;

export class PaymentService {
  readonly #db: Db;
  readonly #gov: GovernanceService;
  readonly #notify: NotificationService;
  readonly #box: KeyBox;
  readonly #publicUrl: string;
  readonly #stripeApi: string;

  constructor(deps: { db: Db; governance: GovernanceService; notifications: NotificationService; instanceSecret: string; publicUrl: string; stripeApi?: string }) {
    this.#db = deps.db;
    this.#gov = deps.governance;
    this.#notify = deps.notifications;
    this.#box = new KeyBox(deps.instanceSecret, 'coactos payment provider keys v1');
    this.#publicUrl = deps.publicUrl;
    this.#stripeApi = deps.stripeApi ?? STRIPE_API;
  }

  // ── what a member sees ──────────────────────────────────────────────────

  async overview(m: AuthedMember): Promise<PaymentsOverview> {
    const p = await this.#providers();
    const org = orgWay(p);
    const [items, mine] = await Promise.all([
      this.#db.query('SELECT * FROM app.payment_items WHERE archived_at IS NULL ORDER BY kind DESC, created_at'),
      this.#db.query(`${VIEW} WHERE p.payer = $1 OR p.payee = $1 ORDER BY p.created_at DESC, p.id LIMIT 200`, [m.identityUuid]),
    ]);
    return {
      members: Boolean(p.members?.enabled), org, test: org === 'stripe' && !p.stripe!.livemode,
      currency: (await this.#currency()).currency,
      items: org ? items.rows.map(itemShape) : [],
      mine: mine.rows.map(shape),
      canManage: await this.#gov.can(m, 'payments.manage', null),
    };
  }

  /** The payment page for one of the organization's items. */
  async start(m: AuthedMember, body: Row): Promise<{ payment: Payment; url: string }> {
    const p = await this.#providers();
    const way = orgWay(p);
    if (!way) throw new IdentityError('This organization does not take payments now.', 409);
    const item = await this.#item(body.itemId);
    if (item.archived_at) throw new IdentityError('This is no longer collected.', 409);
    const amount = item.amount_minor === null ? amountIn(body.amountMinor) : Number(item.amount_minor);
    const live = way !== 'stripe' || Boolean(p.stripe!.livemode);

    if (item.kind === 'fee') await this.#refuseIfPaid(m, item, live);
    const open = (await this.#db.query(`SELECT * FROM app.payments WHERE item_id = $1 AND payer = $2 AND state = 'pending'`, [item.id, m.identityUuid])).rows[0];
    if (open) {
      const again = await this.#reopen(open, way, amount, live, p);
      if (again) return { payment: await this.#view(open.id), url: again };
    }

    const id = newId();
    try {
      await this.#db.query(
        `INSERT INTO app.payments (id, kind, item_id, payer, amount_minor, currency, state, provider, livemode)
         VALUES ($1, $2, $3, $4, $5, $6, 'pending', $7, $8)`,
        [id, item.kind, item.id, m.identityUuid, amount, item.currency, way, live],
      );
    } catch (err) {
      if (/UNIQUE/i.test((err as Error).message)) throw new IdentityError('The payment page is already being opened. Try again in a moment.', 409);
      throw err;
    }
    if (way === 'link') return { payment: await this.#view(id), url: p.link!.url as string };

    try {
      const repeats = item.period !== 'one_time';
      const back = `${this.#publicUrl}/payments/done`;
      const s = await this.#stripe(p.stripe!).call('POST', 'checkout/sessions', {
        mode: repeats ? 'subscription' : 'payment',
        client_reference_id: id,
        // Only Stripe and the organization's admins see this; it names no one.
        metadata: { coactos_payment: id },
        success_url: `${back}?ok=1`, cancel_url: back,
        ...(repeats ? {} : { submit_type: item.kind === 'donation' ? 'donate' : 'pay' }),
        line_items: [{
          quantity: 1,
          price_data: {
            currency: String(item.currency).toLowerCase(), unit_amount: amount,
            product_data: { name: item.name },
            ...(repeats ? { recurring: { interval: item.period === 'monthly' ? 'month' : 'year' } } : {}),
          },
        }],
      }, id);
      const url = this.#pageUrl(s.url);
      if (typeof s.id !== 'string' || !url) throw new StripeError('Stripe did not return a payment page.');
      await this.#db.query('UPDATE app.payments SET stripe_session = $2, updated_at = now() WHERE id = $1', [id, s.id]);
      return { payment: await this.#view(id), url };
    } catch (err) {
      await this.#db.query(`DELETE FROM app.payments WHERE id = $1 AND state = 'pending' AND stripe_session IS NULL`, [id]);
      throw await this.#explain(m, err);
    }
  }

  /** Ask Stripe about a payment now (its event may be late, or have been missed). */
  async check(m: AuthedMember, id: string): Promise<{ payment: Payment }> {
    const row = await this.#own(m, id);
    const p = (await this.#providers()).stripe;
    if (row.stripe_session && (row.state === 'pending' || row.state === 'processing') && p?.api_key_enc) {
      try {
        await this.#settle(await this.#stripe(p).call('GET', `checkout/sessions/${encodeURIComponent(row.stripe_session)}`), new Date());
      } catch (err) { throw await this.#explain(m, err); }
    }
    return { payment: await this.#view(id) };
  }

  /** Someone left the organization: nothing more is taken from them. Fails, to be tried again, while Stripe cannot be reached. */
  async memberLeft(identityUuid: string, name: string): Promise<void> {
    await this.#db.query("UPDATE app.payments SET state = 'cancelled', updated_at = now() WHERE state = 'requested' AND (payer = $1 OR payee = $1)", [identityUuid]);
    const rows = (await this.#db.query("SELECT DISTINCT subscription FROM app.payments WHERE payer = $1 AND renewal = 'on' AND subscription IS NOT NULL", [identityUuid])).rows;
    if (!rows.length) return;
    const p = (await this.#providers()).stripe;
    if (!p?.api_key_enc) {
      // Nothing here can stop it any more, so a person has to.
      const admins = (await this.#db.query('SELECT identity_uuid FROM app.members WHERE is_org_admin')).rows.map((r) => r.identity_uuid as string);
      await this.#notify.notify(admins, { kind: 'payment.renewal', title: `Stop the repeating fee of ${name} in Stripe`, body: 'They are no longer a member, and the organization is not connected to Stripe here any more.', link: 'payments' });
      await this.#db.query("UPDATE app.payments SET renewal = 'ending', updated_at = now() WHERE payer = $1 AND renewal = 'on'", [identityUuid]);
      return;
    }
    for (const { subscription } of rows) {
      await this.#stripe(p).call('POST', `subscriptions/${encodeURIComponent(subscription)}`, { cancel_at_period_end: true });
      await this.#db.query(`UPDATE app.payments SET renewal = 'ending', updated_at = now() WHERE subscription = $1 AND renewal = 'on'`, [subscription]);
    }
  }

  /** The payer stops a fee that repeats: what is paid stays paid, nothing more is taken. */
  async stopRenewal(m: AuthedMember, id: string): Promise<{ payment: Payment }> {
    const row = await this.#row(id);
    if (row.payer !== m.identityUuid) throw new IdentityError('No such payment.', 404);
    if (!row.subscription || row.renewal !== 'on') throw new IdentityError('This payment does not repeat.', 409);
    const p = (await this.#providers()).stripe;
    if (!p?.api_key_enc) throw new IdentityError('Ask an admin to stop it in Stripe: the organization is no longer connected to it here.', 409);
    try {
      await this.#stripe(p).call('POST', `subscriptions/${encodeURIComponent(row.subscription)}`, { cancel_at_period_end: true });
    } catch (err) { throw await this.#explain(m, err); }
    await this.#db.query(`UPDATE app.payments SET renewal = 'ending', updated_at = now() WHERE subscription = $1 AND renewal = 'on'`, [row.subscription]);
    return { payment: await this.#view(id) };
  }

  // ── between members ─────────────────────────────────────────────────────

  async request(m: AuthedMember, body: Row): Promise<{ payment: Payment }> {
    if (!(await this.#providers()).members?.enabled) throw new IdentityError('Payments between members are switched off here.', 409);
    const payer = (await this.#db.query("SELECT identity_uuid FROM app.members WHERE did = $1 AND kind = 'human'", [String(body.payerDid ?? '')])).rows[0];
    if (!payer) throw new IdentityError('No such member.', 404);
    if (payer.identity_uuid === m.identityUuid) throw new IdentityError('Choose someone else to ask.');
    const id = newId();
    await this.#db.query(
      `INSERT INTO app.payments (id, kind, payer, payee, amount_minor, currency, reason, state) VALUES ($1, 'reimbursement', $2, $3, $4, $5, $6, 'requested')`,
      [id, payer.identity_uuid, m.identityUuid, amountIn(body.amountMinor), (await this.#currency()).currency, text(body.reason, 'What it was for', 1, 300)],
    );
    await this.#notify.notify([payer.identity_uuid], { kind: 'payment.requested', title: `${m.displayName} asks you for a reimbursement`, link: 'payments', actor: m.identityUuid });
    return { payment: await this.#view(id) };
  }

  /** The payer says it was sent or declines; the person who asked says it arrived or takes it back. */
  async answer(m: AuthedMember, id: string, body: Row): Promise<{ payment: Payment }> {
    const row = await this.#row(id);
    if (row.kind !== 'reimbursement' || (row.payer !== m.identityUuid && row.payee !== m.identityUuid)) throw new IdentityError('No such request.', 404);
    const asPayer = row.payer === m.identityUuid;
    const from: Record<string, string[]> = asPayer ? { sent: ['requested'], declined: ['requested'] } : { received: ['requested', 'sent'], cancelled: ['requested', 'sent'] };
    const to = String(body.answer ?? '');
    if (!Object.hasOwn(from, to)) throw new IdentityError(asPayer ? 'Say that it was sent, or decline.' : 'Say that it arrived, or take the request back.', 409);
    const done = await this.#db.query(
      `UPDATE app.payments SET state = $2, updated_at = now(), paid_at = CASE WHEN $2 = 'received' THEN now() ELSE paid_at END WHERE id = $1 AND state = ANY($3)`,
      [id, to, from[to]],
    );
    if (!done.rowCount) throw new IdentityError('This request has already been answered.', 409);
    const words: Record<string, string> = {
      sent: `${m.displayName} says your reimbursement was sent`, declined: `${m.displayName} declined your reimbursement`,
      received: `${m.displayName} received your reimbursement`, cancelled: `${m.displayName} took back a reimbursement request`,
    };
    await this.#notify.notify([asPayer ? row.payee : row.payer], { kind: 'payment.answered', title: words[to], link: 'payments', actor: m.identityUuid });
    return { payment: await this.#view(id) };
  }

  // ── settings ────────────────────────────────────────────────────────────

  async settings(m: AuthedMember): Promise<PaymentSettings> {
    await this.#manage(m);
    const p = await this.#providers();
    const cur = await this.#currency();
    const items = (await this.#db.query('SELECT * FROM app.payment_items ORDER BY archived_at IS NOT NULL, kind DESC, created_at')).rows;
    const renewing = (await this.#db.query(`SELECT count(DISTINCT subscription) AS n FROM app.payments WHERE renewal = 'on'`)).rows[0].n as number;
    const confirmed = (r?: Row) => (r?.confirmed_at ? { by: r.confirmed_name as string, at: iso(r.confirmed_at)! } : null);
    return {
      members: { enabled: Boolean(p.members?.enabled) },
      stripe: {
        enabled: Boolean(p.stripe?.enabled), hasKey: Boolean(p.stripe?.api_key_enc),
        keyHint: p.stripe?.api_key_enc ? `…${this.#box.open(p.stripe.api_key_enc).slice(-4)}` : null,
        test: Boolean(p.stripe?.api_key_enc) && !p.stripe!.livemode, confirmed: confirmed(p.stripe), renewing: Number(renewing),
      },
      link: { enabled: Boolean(p.link?.enabled), url: (p.link?.url as string | null) ?? null, confirmed: confirmed(p.link) },
      currency: cur.currency, currencyFixed: cur.fixed, items: items.map(itemShape),
    };
  }

  async setMembers(m: AuthedMember, body: Row): Promise<PaymentSettings> {
    await this.#manage(m);
    await this.#put(m, 'members', { enabled: body.enabled === true });
    return this.settings(m);
  }

  async setStripe(m: AuthedMember, body: Row): Promise<PaymentSettings> {
    await this.#manage(m);
    const now = (await this.#providers()).stripe;
    const set: Row = {};
    if (body.apiKey !== undefined) {
      const key = text(body.apiKey, 'The key', 10, 300);
      if (/^sk_/.test(key)) throw new IdentityError('That is a full-access secret key. Create a restricted key in Stripe with only the permissions listed here, and use that one.');
      if (!/^rk_(live|test)_[A-Za-z0-9]+$/.test(key)) throw new IdentityError('That is not a Stripe restricted key. It starts with rk_live_ or rk_test_.');
      if (this.#stripeApi === STRIPE_API && !this.#publicUrl.startsWith('https://')) throw new IdentityError('Stripe can only confirm payments to an organization with an https address.', 409);
      const stripe = new StripeClient(key, this.#stripeApi);
      const allowed = async (what: string, f: () => Promise<Row>) => f().catch((err: StripeError) => {
        throw new IdentityError(err.status === 401 ? 'Stripe does not know that key.' : err.status === 403 ? `The key is missing a permission: ${what}.` : `Stripe refused the key (${what}): ${err.message}`, 400);
      });
      // Read first: creating the address for events is the only thing this leaves behind.
      await allowed('Checkout Sessions', () => stripe.call('GET', 'checkout/sessions', { limit: 1 }));
      await allowed('Subscriptions', () => stripe.call('GET', 'subscriptions', { limit: 1 }));
      await allowed('Invoices', () => stripe.call('GET', 'invoice_payments', { limit: 1 }));
      const hook = await allowed('Webhook Endpoints', () => stripe.call('POST', 'webhook_endpoints', {
        url: `${this.#publicUrl}/api/v1/payments/stripe/events`, enabled_events: [...STRIPE_EVENTS], api_version: '2026-12-16.endive', description: 'CoActOS',
      }));
      if (typeof hook.secret !== 'string' || typeof hook.id !== 'string') throw new IdentityError('Stripe did not return what is needed to check its messages.', 502);
      await this.#dropHook(now);
      Object.assign(set, { api_key_enc: this.#box.seal(key), webhook_id: hook.id, webhook_secret_enc: this.#box.seal(hook.secret), livemode: key.startsWith('rk_live_') });
    }
    if (body.enabled !== undefined) {
      if (body.enabled === true && !(set.api_key_enc ?? now?.api_key_enc)) throw new IdentityError('Add the Stripe key first.', 409);
      set.enabled = body.enabled === true;
      if (set.enabled) this.#confirm(m, set, now, body);
    }
    await this.#put(m, 'stripe', set);
    if (set.enabled) await this.#db.query(`UPDATE app.payment_providers SET enabled = false WHERE kind = 'link'`);
    return this.settings(m);
  }

  async removeStripe(m: AuthedMember): Promise<PaymentSettings> {
    await this.#manage(m);
    await this.#dropHook((await this.#providers()).stripe);
    await this.#db.query(`DELETE FROM app.payment_providers WHERE kind = 'stripe'`);
    await this.#settingsChanged(m);
    return this.settings(m);
  }

  async setLink(m: AuthedMember, body: Row): Promise<PaymentSettings> {
    await this.#manage(m);
    const now = (await this.#providers()).link;
    const set: Row = {};
    if (body.url !== undefined) {
      const u = secureUrl(String(body.url));
      if (!u) throw new IdentityError('Give the full link, starting with https://.');
      set.url = u.href;
    }
    if (body.enabled !== undefined) {
      if (body.enabled === true && !(set.url ?? now?.url)) throw new IdentityError('Add the link first.', 409);
      set.enabled = body.enabled === true;
      if (set.enabled) this.#confirm(m, set, now, body);
    }
    await this.#put(m, 'link', set);
    if (set.enabled) await this.#db.query(`UPDATE app.payment_providers SET enabled = false WHERE kind = 'stripe'`);
    return this.settings(m);
  }

  async createItem(m: AuthedMember, body: Row): Promise<{ item: PaymentItem }> {
    await this.#manage(m);
    if (body.kind !== 'donation' && body.kind !== 'fee') throw new IdentityError('Choose a donation or a membership fee.');
    const period = (body.period ?? 'one_time') as PaymentPeriod;
    if (!['one_time', 'monthly', 'annually'].includes(period)) throw new IdentityError('Choose once, monthly or yearly.');
    const amount = body.amountMinor === undefined || body.amountMinor === null ? null : amountIn(body.amountMinor);
    if (amount === null && body.kind === 'fee') throw new IdentityError('A membership fee needs an amount.');
    if (amount === null && period !== 'one_time') throw new IdentityError('A donation of any amount is made once. Set an amount for one that repeats.');
    const cur = await this.#currency();
    const currency = String(body.currency ?? cur.currency).toUpperCase();
    if (!(PAYMENT_CURRENCIES as readonly string[]).includes(currency)) throw new IdentityError('That currency is not supported yet.');
    if (cur.fixed && currency !== cur.currency) throw new IdentityError(`Finances counts in ${cur.currency}, so payments must too.`, 409);
    const id = newId();
    await this.#db.query(
      'INSERT INTO app.payment_items (id, kind, name, description, amount_minor, currency, period, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)',
      [id, body.kind, text(body.name, 'The name', 1, 120), text(body.description ?? '', 'The description', 0, 1000), amount, currency, period, m.identityUuid],
    );
    return { item: itemShape(await this.#item(id)) };
  }

  /** What it is and what it costs stay as people agreed to them; a change is a new item. */
  async archiveItem(m: AuthedMember, id: string, body: Row): Promise<{ item: PaymentItem }> {
    await this.#manage(m);
    await this.#item(id);
    await this.#db.query(`UPDATE app.payment_items SET archived_at = ${body.archived === true ? 'coalesce(archived_at, now())' : 'NULL'} WHERE id = $1`, [id]);
    return { item: itemShape(await this.#item(id)) };
  }

  // ── for those who manage payments ───────────────────────────────────────

  async all(m: AuthedMember, before?: string): Promise<{ payments: Payment[]; more: boolean }> {
    await this.#manage(m);
    const last = before ? await this.#row(before) : null;
    const rows = (await this.#db.query(
      `${VIEW} WHERE p.state <> 'expired' ${last ? 'AND (p.created_at < $1 OR (p.created_at = $1 AND p.id > $2))' : ''} ORDER BY p.created_at DESC, p.id LIMIT ${PAGE + 1}`,
      last ? [last.created_at, last.id] : [],
    )).rows;
    return { payments: rows.slice(0, PAGE).map(shape), more: rows.length > PAGE };
  }

  async standing(m: AuthedMember, id: string): Promise<{ item: PaymentItem; members: FeeStanding[] }> {
    await this.#manage(m);
    const item = await this.#item(id);
    if (item.kind !== 'fee') throw new IdentityError('Only membership fees have a standing.', 409);
    const p = await this.#providers();
    const testing = Boolean(p.stripe?.api_key_enc) && !p.stripe!.livemode;
    const rows = (await this.#db.query(
      `SELECT m.did, m.display_name, count(p.id) AS paid, count(CASE WHEN p.id IS NOT NULL AND p.covers_until IS NULL THEN 1 END) AS for_good, max(p.covers_until) AS covers_until
         FROM app.members m LEFT JOIN app.payments p ON p.payer = m.identity_uuid AND p.item_id = $1 AND p.state = 'paid' ${testing ? '' : 'AND p.livemode'}
        WHERE m.kind = 'human' GROUP BY m.identity_uuid ORDER BY m.display_name`, [id],
    )).rows;
    return {
      item: itemShape(item),
      members: rows.map((r) => ({
        did: r.did, displayName: r.display_name, coversUntil: r.for_good ? null : iso(r.covers_until),
        standing: !r.paid ? 'never' : r.for_good || +new Date(r.covers_until) + GRACE_DAYS * DAY > Date.now() ? 'paid' : 'behind',
      })),
    };
  }

  /** Money that came through the organization's own link, or in cash. */
  async record(m: AuthedMember, body: Row): Promise<{ payment: Payment }> {
    await this.#manage(m);
    let row: Row;
    if (body.paymentId) {
      row = await this.#row(String(body.paymentId));
      if (row.provider !== 'link' || row.state !== 'pending') throw new IdentityError('This payment is not waiting to be recorded.', 409);
    } else {
      const item = await this.#item(body.itemId);
      const payer = (await this.#db.query("SELECT identity_uuid FROM app.members WHERE did = $1 AND kind = 'human'", [String(body.did ?? '')])).rows[0];
      if (!payer) throw new IdentityError('No such member.', 404);
      const id = newId();
      await this.#db.query(
        `INSERT INTO app.payments (id, kind, item_id, payer, amount_minor, currency, state, provider) VALUES ($1, $2, $3, $4, $5, $6, 'processing', 'manual')`,
        [id, item.kind, item.id, payer.identity_uuid, item.amount_minor ?? amountIn(body.amountMinor), item.currency],
      );
      row = await this.#row(id);
    }
    await this.#paid(row, { amount: row.amount_minor, at: new Date(), by: m.identityUuid });
    return { payment: await this.#view(row.id) };
  }

  async dismiss(m: AuthedMember, id: string): Promise<{ payment: Payment }> {
    await this.#manage(m);
    const r = await this.#db.query(`UPDATE app.payments SET state = 'cancelled', updated_at = now() WHERE id = $1 AND provider = 'link' AND state = 'pending'`, [id]);
    if (!r.rowCount) throw new IdentityError('This payment is not waiting to be recorded.', 409);
    return { payment: await this.#view(id) };
  }

  // ── what Stripe says ────────────────────────────────────────────────────

  /** An event as it arrived. Anything but a genuine, recent message from Stripe is refused. */
  async stripeEvent(raw: Buffer, signature: unknown): Promise<{ received: true }> {
    const p = (await this.#providers()).stripe;
    if (!p?.webhook_secret_enc) throw new IdentityError('Not found', 404);
    if (!signedByStripe(raw, signature, this.#box.open(p.webhook_secret_enc))) throw new IdentityError('Not signed by Stripe.', 400);
    const e = JSON.parse(raw.toString('utf8')) as Row;
    const o = (e.data?.object ?? {}) as Row;
    const at = new Date(Number(e.created) * 1000);
    switch (e.type) {
      case 'checkout.session.completed':
      case 'checkout.session.async_payment_succeeded':
      case 'checkout.session.expired':
        await this.#settle(o, at);
        break;
      case 'checkout.session.async_payment_failed': {
        const r = await this.#db.query(`UPDATE app.payments SET state = 'failed', updated_at = now() WHERE stripe_session = $1 AND state IN ('pending', 'processing')`, [String(o.id)]);
        const row = r.rowCount ? await this.#by('stripe_session', o.id) : null;
        if (row) await this.#tell(row, 'payment.failed', 'Your payment did not go through', 'Nothing was taken. You can try again.');
        break;
      }
      case 'invoice.paid': await this.#renewed(o, at, p); break;
      case 'invoice.payment_failed': {
        const row = o.billing_reason === 'subscription_create' ? null : await this.#latest(subscriptionOf(o));
        if (row) await this.#tell(row, 'payment.renewal', `${row.item_name} could not be renewed`, 'Stripe could not take the payment and may try again. Your membership is not affected.');
        break;
      }
      case 'customer.subscription.updated': {
        const ending = Boolean(o.cancel_at_period_end) || Boolean(o.cancel_at);
        await this.#db.query(`UPDATE app.payments SET renewal = $2, updated_at = now() WHERE subscription = $1 AND renewal IN ('on', 'ending') AND renewal <> $2`, [String(o.id), ending ? 'ending' : 'on']);
        break;
      }
      case 'customer.subscription.deleted': {
        const r = await this.#db.query(`UPDATE app.payments SET renewal = 'ended', updated_at = now() WHERE subscription = $1 AND renewal <> 'ended'`, [String(o.id)]);
        const row = r.rowCount ? await this.#latest(o.id) : null;
        if (row) await this.#tell(row, 'payment.renewal', `${row.item_name} no longer renews`, 'Nothing more will be taken.');
        break;
      }
      case 'charge.refunded': await this.#refunded(o); break;
      default: // Not something CoActOS asked for.
    }
    return { received: true };
  }

  /** Bring a payment in line with its Checkout Session. Safe to run any number of times. */
  async #settle(s: Row, at: Date) {
    const row = typeof s.id === 'string' ? await this.#by('stripe_session', s.id) : null;
    if (!row) return; // The account may be used for other things too.
    if (s.status === 'expired') {
      await this.#db.query(`UPDATE app.payments SET state = 'expired', updated_at = now() WHERE id = $1 AND state = 'pending'`, [row.id]);
    } else if (s.status === 'complete' && s.payment_status === 'paid') {
      if (String(s.currency).toUpperCase() !== row.currency || !Number.isInteger(s.amount_total) || s.amount_total < 1) throw new Error(`payment ${row.id}: Stripe reports another currency or no amount`);
      const invoice = idOf(s.invoice);
      const intent = idOf(s.payment_intent) ?? (invoice ? await this.#intentOf(invoice) : null);
      await this.#paid(row, { amount: s.amount_total, at, intent, invoice, subscription: idOf(s.subscription) });
    } else if (s.status === 'complete') {
      await this.#db.query(`UPDATE app.payments SET state = 'processing', updated_at = now() WHERE id = $1 AND state = 'pending'`, [row.id]);
    }
  }

  /** A fee that repeats was collected again. The first time is the Checkout Session's. */
  async #renewed(inv: Row, at: Date, p: Row) {
    if (inv.billing_reason === 'subscription_create' || !Number.isInteger(inv.amount_paid) || inv.amount_paid < 1) return;
    const last = await this.#latest(subscriptionOf(inv));
    if (!last || typeof inv.id !== 'string' || String(inv.currency).toUpperCase() !== last.currency) return;
    const id = newId();
    const added = await this.#db.query(
      `INSERT INTO app.payments (id, kind, item_id, payer, amount_minor, currency, state, provider, livemode, stripe_invoice)
       VALUES ($1, $2, $3, $4, $5, $6, 'processing', 'stripe', $7, $8) ON CONFLICT (stripe_invoice) DO NOTHING`,
      [id, last.kind, last.item_id, last.payer, inv.amount_paid, last.currency, Boolean(p.livemode), inv.id],
    );
    const row = added.rowCount ? await this.#row(id) : (await this.#by('stripe_invoice', inv.id))!;
    await this.#paid(row, { amount: inv.amount_paid, at, invoice: inv.id, intent: await this.#intentOf(inv.id), subscription: last.subscription, renewal: last.renewal });
  }

  /** Money went back. Finances keeps what is left of it; a payment returned in full leaves Finances. */
  async #refunded(charge: Row) {
    const row = idOf(charge.payment_intent) ? await this.#by('stripe_intent', idOf(charge.payment_intent)!) : null;
    const back = Number(charge.amount_refunded);
    if (!row || !Number.isInteger(back) || back <= row.refunded_minor) return;
    const full = back >= row.amount_minor;
    if (row.transaction_id) {
      if (full) await this.#db.query('UPDATE app.transactions SET voided_at = now(), voided_by = recorded_by WHERE id = $1 AND voided_at IS NULL', [row.transaction_id]);
      else await this.#db.query('UPDATE app.transactions SET amount_minor = $2 WHERE id = $1', [row.transaction_id, row.amount_minor - back]);
    }
    await this.#db.query(`UPDATE app.payments SET refunded_minor = $2, state = $3, updated_at = now() WHERE id = $1`, [row.id, back, full ? 'refunded' : row.state]);
    await this.#tell(row, 'payment.refunded', `${full ? 'Your payment was' : 'Part of your payment was'} refunded`, row.item_name);
  }

  /**
   * Count a payment, once. The Finances entry has the payment's own id and goes first, so a
   * second attempt, or one after a crash in between, finds it there and only finishes the job.
   */
  async #paid(row: Row, d: { amount: number; at: Date; intent?: string | null; invoice?: string | null; subscription?: string | null; renewal?: string | null; by?: string }) {
    if (!['pending', 'processing', 'expired', 'failed'].includes(row.state)) return;
    const item = await this.#item(row.item_id);
    const tx = row.livemode ? `payment-${row.id}` : null; // A test payment is no revenue.
    if (tx) {
      // No name here: those who may see Finances may not see who paid. "Recorded by" is whoever set this up.
      await this.#db.query(
        `INSERT INTO app.transactions (id, kind, amount_minor, currency, category, description, occurred_on, recorded_by)
         VALUES ($1, 'revenue', $2, $3, $4, $5, $6, $7) ON CONFLICT (id) DO NOTHING`,
        [tx, d.amount, row.currency, item.kind === 'fee' ? 'Membership fees' : 'Donations', item.name, d.at.toISOString().slice(0, 10), d.by ?? item.created_by],
      );
    }
    const done = await this.#db.query(
      `UPDATE app.payments SET state = 'paid', amount_minor = $2, paid_at = $3, covers_until = $4, transaction_id = $5, updated_at = now(),
              stripe_intent = coalesce($6, stripe_intent), stripe_invoice = coalesce($7, stripe_invoice), subscription = $8, renewal = $9
        WHERE id = $1 AND state IN ('pending', 'processing', 'expired', 'failed')`,
      [row.id, d.amount, d.at, periodAfter(d.at, item.period), tx, d.intent ?? null, d.invoice ?? null, d.subscription ?? null, d.subscription ? d.renewal ?? 'on' : null],
    );
    if (done.rowCount) await this.#tell({ ...row, item_name: item.name }, 'payment.paid', 'Your payment arrived', item.name);
  }

  // ── helpers ─────────────────────────────────────────────────────────────

  async #refuseIfPaid(m: AuthedMember, item: Row, live: boolean) {
    const paid = (await this.#db.query(
      `SELECT renewal, covers_until FROM app.payments WHERE item_id = $1 AND payer = $2 AND state = 'paid' AND livemode = $3 ORDER BY covers_until IS NULL DESC, covers_until DESC LIMIT 1`,
      [item.id, m.identityUuid, live],
    )).rows[0];
    if (!paid) return;
    if (paid.renewal === 'on') throw new IdentityError('You already pay this. It renews by itself.', 409);
    if (!paid.covers_until) throw new IdentityError('You have already paid this.', 409);
    if (+new Date(paid.covers_until) > Date.now() + 14 * DAY) throw new IdentityError(`You have paid until ${iso(paid.covers_until)!.slice(0, 10)}.`, 409);
  }

  /** The page of a payment that was started and not finished, or null after clearing it away. */
  async #reopen(row: Row, way: 'stripe' | 'link', amount: number, live: boolean, p: Record<string, Row | undefined>): Promise<string | null> {
    if (row.provider === 'link') {
      if (way === 'link' && row.amount_minor === amount) return p.link!.url as string;
    } else if (!row.stripe_session) {
      if (Date.now() - +new Date(row.created_at) < 60_000) throw new IdentityError('The payment page is already being opened. Try again in a moment.', 409);
    } else if (p.stripe?.api_key_enc && Boolean(row.livemode) === Boolean(p.stripe.livemode)) {
      const stripe = this.#stripe(p.stripe);
      const path = `checkout/sessions/${encodeURIComponent(row.stripe_session)}`;
      const s = await stripe.call('GET', path).catch((err: StripeError) => { if (err.status === 404) return null; throw new IdentityError('Stripe could not be reached. Try again in a moment.', 502); });
      if (s?.status === 'complete') {
        await this.#settle(s, new Date());
        throw new IdentityError('Your last payment has just arrived. Look at it before paying again.', 409);
      }
      if (s?.status === 'open') {
        const url = this.#pageUrl(s.url);
        if (way === 'stripe' && row.amount_minor === amount && live === Boolean(row.livemode) && url) return url;
        // Close the other page, so that nobody pays twice. If it cannot be closed, it may be being paid now.
        await stripe.call('POST', `${path}/expire`).catch(() => { throw new IdentityError('Another payment page is still open. Finish it or try again later.', 409); });
      }
    }
    await this.#db.query(`UPDATE app.payments SET state = 'expired', updated_at = now() WHERE id = $1 AND state = 'pending'`, [row.id]);
    return null;
  }

  /** The PaymentIntent behind an invoice: what a later refund will name. */
  async #intentOf(invoice: string): Promise<string | null> {
    const p = (await this.#providers()).stripe;
    if (!p?.api_key_enc) return null;
    const list = await this.#stripe(p).call('GET', 'invoice_payments', { invoice, limit: 10 });
    const paid = ((list.data ?? []) as Row[]).find((x) => x.status === 'paid' && x.payment?.payment_intent);
    return idOf(paid?.payment?.payment_intent);
  }

  #stripe(p: Row): StripeClient { return new StripeClient(this.#box.open(p.api_key_enc), this.#stripeApi); }

  /** Only ever a page of Stripe's (or, in tests, of its stand-in). */
  #pageUrl(v: unknown): string | null {
    const u = typeof v === 'string' ? secureUrl(v) : null;
    if (u) return u.href;
    return this.#stripeApi !== STRIPE_API && typeof v === 'string' && v.startsWith(this.#stripeApi) ? v : null;
  }

  /** Stripe's reason for those who can act on it; for others, whom to ask. */
  async #explain(m: AuthedMember, err: unknown): Promise<Error> {
    if (!(err instanceof StripeError)) return err as Error;
    return new IdentityError(await this.#gov.can(m, 'payments.manage', null) ? `Stripe: ${err.message}` : 'The payment service did not answer as expected. Try again, or tell an admin.', 502);
  }

  async #manage(m: AuthedMember) { await this.#gov.require(m, 'payments.manage', null); }

  async #providers(): Promise<{ members?: Row; stripe?: Row; link?: Row }> {
    const rows = (await this.#db.query('SELECT p.*, m.display_name AS confirmed_name FROM app.payment_providers p LEFT JOIN app.members m ON m.identity_uuid = p.confirmed_by')).rows;
    return Object.fromEntries(rows.map((r) => [r.kind, r]));
  }

  #confirm(m: AuthedMember, set: Row, now: Row | undefined, body: Row) {
    if (now?.confirmed_at) return;
    if (body.confirmed !== true) throw new IdentityError('Confirm that the organization may collect this money.', 409);
    set.confirmed_by = m.identityUuid;
    set.confirmed_at = new Date();
  }

  async #put(m: AuthedMember, kind: 'members' | 'stripe' | 'link', set: Row) {
    const cols = Object.keys(set); // fixed names from this file, never from a request
    await this.#db.query('INSERT INTO app.payment_providers (kind, updated_by) VALUES ($1, $2) ON CONFLICT (kind) DO NOTHING', [kind, m.identityUuid]);
    await this.#db.query(
      `UPDATE app.payment_providers SET ${cols.map((c, i) => `${c} = $${i + 3}, `).join('')}updated_by = $2, updated_at = now() WHERE kind = $1`,
      [kind, m.identityUuid, ...cols.map((c) => set[c])],
    );
    await this.#settingsChanged(m);
  }

  async #settingsChanged(m: AuthedMember) {
    const admins = (await this.#db.query('SELECT identity_uuid FROM app.members WHERE is_org_admin')).rows.map((r) => r.identity_uuid as string);
    await this.#notify.notify(admins, { kind: 'payment.settings', title: `${m.displayName} changed how the organization takes payments`, link: 'payment-settings', actor: m.identityUuid });
  }

  /** Best effort: a key that no longer works cannot remove its own address in Stripe. */
  async #dropHook(p: Row | undefined) {
    if (!p?.webhook_id || !p.api_key_enc) return;
    await this.#stripe(p).call('DELETE', `webhook_endpoints/${encodeURIComponent(p.webhook_id)}`).catch(() => {});
  }

  /** The one currency Finances and payments share. Fixed once either has an amount in it. */
  async #currency(): Promise<{ currency: string; fixed: boolean }> {
    const r = (await this.#db.query(
      `SELECT currency FROM (
         SELECT currency, 1 AS o, recorded_at AS t FROM app.balances WHERE voided_at IS NULL
         UNION ALL SELECT currency, 2, recorded_at FROM app.transactions WHERE voided_at IS NULL
         UNION ALL SELECT currency, 3, created_at FROM app.payment_items
         UNION ALL SELECT currency, 4, created_at FROM app.payments) ORDER BY o, t DESC LIMIT 1`,
    )).rows[0];
    return { currency: r?.currency ?? 'USD', fixed: Boolean(r) };
  }

  async #item(id: unknown): Promise<Row> {
    const r = (await this.#db.query('SELECT * FROM app.payment_items WHERE id = $1', [String(id ?? '')])).rows[0];
    if (!r) throw new IdentityError('No such donation or fee.', 404);
    return r;
  }

  async #row(id: string): Promise<Row> {
    const r = (await this.#db.query(`${VIEW} WHERE p.id = $1`, [id])).rows[0];
    if (!r) throw new IdentityError('No such payment.', 404);
    return r;
  }

  async #by(column: 'stripe_session' | 'stripe_invoice' | 'stripe_intent', value: string): Promise<Row | null> {
    return (await this.#db.query(`${VIEW} WHERE p.${column} = $1`, [value])).rows[0] ?? null;
  }

  async #latest(subscription: unknown): Promise<Row | null> {
    if (typeof subscription !== 'string') return null;
    return (await this.#db.query(`${VIEW} WHERE p.subscription = $1 ORDER BY p.paid_at DESC, p.created_at DESC LIMIT 1`, [subscription])).rows[0] ?? null;
  }

  /** A payment its payer, its payee or someone who manages payments may see. */
  async #own(m: AuthedMember, id: string): Promise<Row> {
    const row = await this.#row(id);
    if (row.payer !== m.identityUuid && row.payee !== m.identityUuid && !(await this.#gov.can(m, 'payments.manage', null))) throw new IdentityError('No such payment.', 404);
    return row;
  }

  async #view(id: string): Promise<Payment> { return shape(await this.#row(id)); }

  async #tell(row: Row, kind: 'payment.paid' | 'payment.failed' | 'payment.refunded' | 'payment.renewal', title: string, body: string) {
    await this.#notify.notify([row.payer], { kind, title, body, link: 'payments' });
  }
}

const orgWay = (p: { stripe?: Row; link?: Row }): 'stripe' | 'link' | null => (p.stripe?.enabled ? 'stripe' : p.link?.enabled ? 'link' : null);
const idOf = (v: unknown): string | null => (typeof v === 'string' ? v : v && typeof (v as Row).id === 'string' ? (v as Row).id : null);
const subscriptionOf = (inv: Row): string | null => idOf(inv.parent?.subscription_details?.subscription);
const iso = (v: unknown): string | null => (v ? new Date(v as string).toISOString() : null);

function itemShape(r: Row): PaymentItem {
  return { id: r.id, kind: r.kind, name: r.name, description: r.description, amountMinor: r.amount_minor === null ? null : Number(r.amount_minor), currency: r.currency, period: r.period, archived: Boolean(r.archived_at) };
}

function shape(r: Row): Payment {
  return {
    id: r.id, kind: r.kind, itemId: r.item_id, itemName: r.item_name ?? null,
    payer: { did: r.payer_did, displayName: r.payer_name }, payee: r.payee ? { did: r.payee_did, displayName: r.payee_name } : null,
    amountMinor: Number(r.amount_minor), refundedMinor: Number(r.refunded_minor), currency: r.currency, reason: r.reason,
    state: r.state, provider: r.provider, test: !r.livemode, renewal: r.renewal,
    paidAt: iso(r.paid_at), coversUntil: iso(r.covers_until), createdAt: iso(r.created_at)!,
  };
}

function text(v: unknown, field: string, min: number, max: number): string {
  const s = typeof v === 'string' ? v.trim() : '';
  if (s.length < min || s.length > max) throw new IdentityError(`${field} must be ${min}–${max} characters.`);
  return s;
}

function amountIn(v: unknown): number {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 50 || v > MAX_MINOR) throw new IdentityError('Give an amount of at least 0.50.');
  return v;
}
