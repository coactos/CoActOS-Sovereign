/** Payments: off until switched on, seen only by those involved, counted once and only when Stripe says so. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { InstanceClient } from '@coactos/client-core';
import { deviceWithVta } from '../scripts/device-sim.ts';
import { startInstance, type RunningInstance } from './helpers.ts';
import { fakeStripe } from './fake-stripe.ts';

type Dev = Awaited<ReturnType<typeof deviceWithVta>>;
let inst: RunningInstance;
let stripe: Awaited<ReturnType<typeof fakeStripe>>;
let ada: Dev, grace: Dev, eve: Dev;
const api = () => new InstanceClient(inst.url);
const tok = (d: Dev) => d.client.accessToken(inst.url);
const refused = (status: number, words?: RegExp) => (e: unknown) => {
  assert.equal((e as { status?: number }).status, status, (e as Error).message);
  if (words) assert.match((e as Error).message, words);
  return true;
};
const titles = async (d: Dev) => (await api().notifications(await tok(d))).notifications.map((n) => n.title);
const revenue = async () => (await api().finances(await tok(ada))).revenueMinor;
const item = async (body: Parameters<InstanceClient['createPaymentItem']>[1]) => (await api().createPaymentItem(await tok(ada), body)).item;
/** Start a payment and return it with its Stripe session. */
const begin = async (d: Dev, itemId: string, amountMinor?: number) => {
  const r = await api().startPayment(await tok(d), { itemId, amountMinor });
  return { ...r, sid: r.url.split('/pay/')[1] };
};
const mine = async (d: Dev, id: string) => (await api().payments(await tok(d))).mine.find((p) => p.id === id);

before(async () => {
  stripe = await fakeStripe();
  inst = await startInstance('payments.example.com', { stripeApi: stripe.base() });
  ada = await deviceWithVta('Ada');
  await ada.client.useLink(await inst.setupLink('Payments Co-op'), 'Ada');
  const inv = await api().createInvite(await tok(ada), { maxUses: 5 });
  grace = await deviceWithVta('Grace'); await grace.client.useLink(inv.joinUrl, 'Grace');
  eve = await deviceWithVta('Eve'); await eve.client.useLink(inv.joinUrl, 'Eve');
});
after(async () => { await inst.close(); await stripe.close(); });

test('everything is off at first, and only those who manage payments can switch it on', async () => {
  assert.deepEqual((await api().me(await tok(grace))).payments, { members: false, org: false, mine: false });
  await assert.rejects(api().requestReimbursement(await tok(grace), { payerDid: ada.did, amountMinor: 1500, reason: 'Ticket' }), refused(409, /switched off/));
  await assert.rejects(api().setMemberPayments(await tok(grace), true), refused(403));
  await assert.rejects(api().paymentSettings(await tok(grace)), refused(403));
  await assert.rejects(api().createPaymentItem(await tok(grace), { kind: 'donation', name: 'X' }), refused(403));
  await assert.rejects(api().allPayments(await tok(grace)), refused(403));
});

test('a reimbursement is seen by its payer, its payee and admins, and each says only their own part', async () => {
  await api().setMemberPayments(await tok(ada), true);
  const { payment } = await api().requestReimbursement(await tok(grace), { payerDid: eve.did, amountMinor: 1500, reason: 'Choir ticket' });
  assert.equal(payment.state, 'requested');
  assert.ok((await titles(eve)).includes('Grace asks you for a reimbursement'));
  assert.ok(await mine(eve, payment.id));
  assert.ok((await api().allPayments(await tok(ada))).payments.some((p) => p.id === payment.id));
  const other = await deviceWithVta('Olu');
  await other.client.useLink((await api().createInvite(await tok(ada), { maxUses: 1 })).joinUrl, 'Olu');
  assert.equal(await mine(other, payment.id), undefined);
  await assert.rejects(api().answerReimbursement(await tok(other), payment.id, 'sent'), refused(404));
  await assert.rejects(api().checkPayment(await tok(other), payment.id), refused(404));
  await assert.rejects(api().answerReimbursement(await tok(ada), payment.id, 'received'), refused(404)); // seeing is not answering
  await assert.rejects(api().answerReimbursement(await tok(eve), payment.id, 'received'), refused(409));
  await assert.rejects(api().answerReimbursement(await tok(grace), payment.id, 'sent'), refused(409));
  await api().answerReimbursement(await tok(eve), payment.id, 'sent');
  assert.equal((await api().answerReimbursement(await tok(grace), payment.id, 'received')).payment.state, 'received');
  await assert.rejects(api().answerReimbursement(await tok(grace), payment.id, 'cancelled'), refused(409));
  assert.equal(await revenue(), 0); // between members, not the organization's money
  await assert.rejects(api().requestReimbursement(await tok(grace), { payerDid: grace.did, amountMinor: 1500, reason: 'Me' }), refused(400));
  await assert.rejects(api().requestReimbursement(await tok(grace), { payerDid: eve.did, amountMinor: 12.5, reason: 'Half' }), refused(400));
});

test('a Stripe key must be restricted and complete, is never shown again, and needs a confirmation', async () => {
  const t = await tok(ada);
  await assert.rejects(api().setStripe(t, { apiKey: 'sk_live_abcdefgh12345' }), refused(400, /full-access/));
  await assert.rejects(api().setStripe(t, { apiKey: 'pk_live_abcdefgh12345' }), refused(400));
  await assert.rejects(api().setStripe(t, { enabled: true, confirmed: true }), refused(409));
  stripe.state.deny = 'webhook_endpoints';
  await assert.rejects(api().setStripe(t, { apiKey: 'rk_live_abcdefgh12345' }), refused(400, /Webhook Endpoints/));
  stripe.state.deny = '';
  assert.equal((await api().paymentSettings(t)).stripe.hasKey, false);
  const s = await api().setStripe(t, { apiKey: 'rk_live_abcdefgh12345' });
  assert.equal(s.stripe.keyHint, '…2345');
  assert.equal(s.stripe.enabled, false);
  const row = (await inst.env.db.query(`SELECT * FROM app.payment_providers WHERE kind = 'stripe'`)).rows[0];
  assert.ok(!JSON.stringify(row).includes('abcdefgh') && !JSON.stringify(row).includes(stripe.hook().secret));
  await assert.rejects(api().setStripe(t, { enabled: true }), refused(409, /Confirm/));
  const on = await api().setStripe(t, { enabled: true, confirmed: true });
  assert.equal(on.stripe.confirmed?.by, 'Ada');
  assert.equal((await api().me(await tok(grace))).payments?.org, true);
});

test('a donation counts once, when Stripe says so, and Finances never says who gave', async () => {
  const gift = await item({ kind: 'donation', name: 'Piano fund' });
  await assert.rejects(begin(grace, gift.id), refused(400));
  const { payment, sid, url } = await begin(grace, gift.id, 2500);
  assert.equal(payment.state, 'pending');
  const sent = stripe.calls.filter((c) => c.path === 'checkout/sessions' && c.method === 'POST').at(-1)!.body;
  assert.equal(sent.get('line_items[0][price_data][unit_amount]'), '2500');
  assert.ok(![...sent.values()].some((v) => /grace/i.test(v) || v.includes(grace.did)), 'no name goes to Stripe');
  assert.equal((await begin(grace, gift.id, 2500)).url, url, 'pressing again opens the same page');
  await api().checkPayment(await tok(grace), payment.id);
  assert.equal((await mine(grace, payment.id))?.state, 'pending', 'coming back proves nothing');

  const s = stripe.finish(sid);
  const raw = stripe.event('checkout.session.completed', s);
  assert.equal((await stripe.post(raw, stripe.sign(raw, 'whsec_wrong'))).status, 400);
  assert.equal((await stripe.post(raw, stripe.sign(raw, stripe.hook().secret, Date.now() / 1000 - 900 | 0))).status, 400, 'too old');
  assert.equal((await stripe.post(raw.replace('2500', '1'), stripe.sign(raw, stripe.hook().secret))).status, 400, 'changed');
  assert.equal((await stripe.post(raw, '')).status, 400);
  assert.equal(await revenue(), 0);
  await Promise.all([1, 2, 3].map(() => stripe.post(raw, stripe.sign(raw, stripe.hook().secret))));
  await api().checkPayment(await tok(grace), payment.id);
  assert.equal((await mine(grace, payment.id))?.state, 'paid');
  assert.equal(await revenue(), 2500);
  assert.equal((await titles(grace)).filter((x) => x === 'Your payment arrived').length, 1);
  const tx = (await api().financeTransactions(await tok(ada))).transactions.find((x) => x.description === 'Piano fund')!;
  assert.ok(!JSON.stringify(tx).includes('Grace'));
  await assert.rejects(api().voidTransaction(await tok(ada), tx.id), refused(409, /Refund it there/));
});

test('those who see Finances but do not manage payments get one total', async () => {
  await api().setRule(await tok(ada), null, 'finance.view', { actor_is_verified_member: true });
  const seen = await api().financeTransactions(await tok(grace));
  assert.equal(seen.transactions.length, 0);
  assert.equal(seen.fromPaymentsMinor, 2500);
});

test('Stripe can be asked when its message was missed; a slow bank payment waits', async () => {
  const gift = await item({ kind: 'donation', name: 'Choir robes', amountMinor: 1000 });
  const a = await begin(eve, gift.id, 9_999); // a set amount wins over what the app sends
  assert.equal(a.payment.amountMinor, 1000);
  stripe.finish(a.sid);
  assert.equal((await api().checkPayment(await tok(eve), a.payment.id)).payment.state, 'paid');
  const b = await begin(eve, gift.id);
  const s = stripe.finish(b.sid, false);
  await stripe.emit('checkout.session.completed', s);
  assert.equal((await mine(eve, b.payment.id))?.state, 'processing');
  await stripe.emit('checkout.session.async_payment_failed', s);
  assert.equal((await mine(eve, b.payment.id))?.state, 'failed');
  assert.equal(await revenue(), 3500);
});

test('refunds in Stripe change Finances', async () => {
  const before = await revenue();
  const gift = await item({ kind: 'donation', name: 'Tea', amountMinor: 1000 });
  const { payment, sid } = await begin(grace, gift.id);
  await stripe.pay(sid);
  const intent = stripe.sessions.get(sid).payment_intent;
  await stripe.emit('charge.refunded', { payment_intent: intent, amount_refunded: 400 });
  assert.equal(await revenue(), before + 600);
  await stripe.emit('charge.refunded', { payment_intent: intent, amount_refunded: 1000 });
  await stripe.emit('charge.refunded', { payment_intent: intent, amount_refunded: 400 }); // late
  assert.equal(await revenue(), before);
  assert.equal((await mine(grace, payment.id))?.state, 'refunded');
});

test('a monthly fee renews, shows who is behind, and can be stopped by its payer', async () => {
  const fee = await item({ kind: 'fee', name: 'Membership', amountMinor: 1200, period: 'monthly' });
  await assert.rejects(item({ kind: 'fee', name: 'No amount' }), refused(400));
  await assert.rejects(item({ kind: 'fee', name: 'Other money', amountMinor: 100, currency: 'EUR' }), refused(409));
  const { payment, sid } = await begin(grace, fee.id);
  const base = await revenue();
  const s = stripe.finish(sid);
  // Stripe promises no order: the first invoice may come before the session.
  await stripe.emit('invoice.paid', { id: s.invoice, billing_reason: 'subscription_create', amount_paid: 1200, currency: 'usd', parent: { subscription_details: { subscription: s.subscription } } });
  await stripe.emit('checkout.session.completed', s);
  assert.equal(await revenue(), base + 1200, 'the first month counts once');
  await assert.rejects(begin(grace, fee.id), refused(409, /renews/));
  const next = { id: stripe.newId('in'), billing_reason: 'subscription_cycle', amount_paid: 1200, currency: 'usd', parent: { subscription_details: { subscription: s.subscription } } };
  stripe.intents.set(next.id, 'pi_second');
  await stripe.emit('invoice.paid', next); await stripe.emit('invoice.paid', next);
  assert.equal(await revenue(), base + 2400, 'and the second once');
  await stripe.emit('charge.refunded', { payment_intent: 'pi_second', amount_refunded: 1200 });
  assert.equal(await revenue(), base + 1200);

  const who = async () => Object.fromEntries((await api().feeStanding(await tok(ada), fee.id)).members.map((x) => [x.displayName, x.standing]));
  assert.equal((await who()).Grace, 'paid');
  assert.equal((await who()).Eve, 'never');
  await assert.rejects(api().feeStanding(await tok(grace), fee.id), refused(403));

  await assert.rejects(api().stopRenewal(await tok(ada), payment.id), refused(404));
  // Even after an admin switched Stripe off for new payments.
  await api().setStripe(await tok(ada), { enabled: false });
  assert.deepEqual((await api().me(await tok(grace))).payments, { members: true, org: false, mine: true });
  assert.equal((await api().stopRenewal(await tok(grace), payment.id)).payment.renewal, 'ending');
  await api().setStripe(await tok(ada), { enabled: true });
  assert.equal(stripe.calls.at(-1)!.body.get('cancel_at_period_end'), 'true');
  await stripe.emit('customer.subscription.deleted', { id: s.subscription });
  assert.equal((await mine(grace, payment.id))?.renewal, 'ended');
  await inst.env.db.query(`UPDATE app.payments SET covers_until = $2 WHERE id = $1`, [payment.id, new Date(Date.now() - 5 * 86_400_000)]);
  assert.equal((await who()).Grace, 'behind');
  assert.ok((await api().circles(await tok(grace))).circles, 'being behind blocks nothing');
});

test('someone who leaves pays nothing more', async () => {
  const lin = await deviceWithVta('Lin');
  await lin.client.useLink((await api().createInvite(await tok(ada), {})).joinUrl, 'Lin');
  const fee = await item({ kind: 'fee', name: 'Desk', amountMinor: 900, period: 'monthly' });
  const { payment, sid } = await begin(lin, fee.id);
  await stripe.emit('checkout.session.completed', stripe.finish(sid));
  assert.equal((await api().departure(await tok(lin), lin.did)).renewals, 1);
  assert.deepEqual(await api().leaveOrganization(await tok(lin)), { left: true, complete: true });
  assert.equal(stripe.calls.at(-1)!.body.get('cancel_at_period_end'), 'true');
  assert.equal((await inst.env.db.query('SELECT renewal FROM app.payments WHERE id = $1', [payment.id])).rows[0].renewal, 'ending');
});

test('a test key takes no real money, so it adds nothing to Finances', async () => {
  const before = await revenue();
  await api().setStripe(await tok(ada), { apiKey: 'rk_test_abcdefgh12345' });
  assert.ok(stripe.calls.some((c) => c.method === 'DELETE' && c.path.startsWith('webhook_endpoints/')), 'the earlier address is removed');
  const gift = await item({ kind: 'donation', name: 'Try-out', amountMinor: 700 });
  const { payment, sid } = await begin(eve, gift.id);
  await stripe.pay(sid);
  const p = await mine(eve, payment.id);
  assert.equal(p?.state, 'paid'); assert.equal(p?.test, true);
  assert.equal(await revenue(), before);
});

test('an organization’s own link is recorded by hand', async () => {
  const t = await tok(ada);
  await assert.rejects(api().setPaymentLink(t, { url: 'http://pay.example/choir' }), refused(400));
  await api().setPaymentLink(t, { url: 'https://pay.example/choir', enabled: true, confirmed: true });
  assert.equal((await api().payments(await tok(eve))).org, 'link');
  assert.equal((await api().paymentSettings(t)).stripe.enabled, false, 'one way at a time');
  const gift = await item({ kind: 'donation', name: 'Lamps', amountMinor: 800 });
  const { payment, url } = await begin(eve, gift.id);
  assert.equal(url, 'https://pay.example/choir');
  const before = await revenue();
  await assert.rejects(api().recordPayment(await tok(eve), { paymentId: payment.id }), refused(403));
  await api().recordPayment(t, { paymentId: payment.id });
  await assert.rejects(api().recordPayment(t, { paymentId: payment.id }), refused(409));
  await api().recordPayment(t, { itemId: gift.id, did: grace.did });
  assert.equal(await revenue(), before + 1600);
});

test('a member hears when their own payment link changes', async () => {
  const send = async (revision: number, value: string) => api().setMyProfile(await tok(grace), { revision, profile: { uuid: 'p', label: 'Singer', purpose: '', details: [{ key: 'Pay with Venmo', value }] }, held: [] });
  const count = async () => (await titles(grace)).filter((x) => x === 'Your payment links changed').length;
  await send(1, '@grace'); assert.equal(await count(), 1);
  await send(2, '@grace'); assert.equal(await count(), 1);
  await send(3, '@mallory'); assert.equal(await count(), 2);
});
