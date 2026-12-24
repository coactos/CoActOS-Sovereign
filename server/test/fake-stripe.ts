/** A stand-in for Stripe that keeps sessions in memory and signs its events the way Stripe does. */
import { createHmac, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';

export async function fakeStripe() {
  const sessions = new Map<string, any>();
  const calls: Array<{ method: string; path: string; body: URLSearchParams; key: string }> = [];
  const intents = new Map<string, string>(); // invoice → payment intent
  let hook: { url: string; secret: string; id: string } | null = null;
  const state = { deny: '' };
  const id = (p: string) => `${p}_${randomBytes(6).toString('hex')}`;
  const server = createServer(async (q, r) => {
    const chunks: Buffer[] = [];
    for await (const c of q) chunks.push(c as Buffer);
    const u = new URL(q.url!, 'http://x');
    const path = u.pathname.replace(/^\/v1\//, '');
    const body = q.method === 'GET' ? u.searchParams : new URLSearchParams(Buffer.concat(chunks).toString());
    if (path.startsWith('/pay/')) {
      const sid = path.slice(5);
      if (u.searchParams.get('go')) { await pay(sid); r.writeHead(302, { location: sessions.get(sid).success_url }); return r.end(); }
      r.setHeader('content-type', 'text/html');
      const s = sessions.get(sid);
      return r.end(`<body style="font:20px system-ui;padding:3rem"><h1>Stand-in for Stripe</h1><p>${s?.name}: ${(s?.amount_total ?? 0) / 100} ${s?.currency.toUpperCase()}</p><p>No real money.</p><a href="?go=1">Pay</a> &nbsp; <a href="${s?.cancel_url}">Cancel</a>`);
    }
    calls.push({ method: q.method!, path, body, key: String(q.headers.authorization).replace('Bearer ', '') });
    const send = (o: unknown, code = 200) => { r.writeHead(code, { 'content-type': 'application/json' }); r.end(JSON.stringify(o)); };
    if (state.deny && path.startsWith(state.deny)) return send({ error: { message: 'The provided key does not have the required permissions' } }, 403);
    if (path === 'webhook_endpoints') { hook = { url: body.get('url')!, secret: `whsec_${randomBytes(16).toString('hex')}`, id: id('we') }; return send({ id: hook.id, secret: hook.secret }); }
    if (path.startsWith('webhook_endpoints/')) return send({ deleted: true });
    if (path === 'checkout/sessions' && q.method === 'GET') return send({ data: [] });
    if (path === 'checkout/sessions') {
      const sid = id('cs_test');
      const s = {
        id: sid, status: 'open', payment_status: 'unpaid', mode: body.get('mode'), currency: body.get('line_items[0][price_data][currency]'),
        amount_total: Number(body.get('line_items[0][price_data][unit_amount]')), url: `${base()}/pay/${sid}`, name: body.get('line_items[0][price_data][product_data][name]'),
        success_url: body.get('success_url'), cancel_url: body.get('cancel_url'), payment_intent: null as string | null, subscription: null as string | null, invoice: null as string | null,
      };
      sessions.set(sid, s);
      return send(s);
    }
    const m = /^checkout\/sessions\/([^/]+)(\/expire)?$/.exec(path);
    if (m) { const s = sessions.get(m[1]); if (!s) return send({ error: { message: 'No such session' } }, 404); if (m[2]) s.status = 'expired'; return send(s); }
    if (path === 'invoice_payments') { const inv = body.get('invoice'); return send({ data: inv && intents.has(inv) ? [{ status: 'paid', payment: { type: 'payment_intent', payment_intent: intents.get(inv) } }] : [] }); }
    if (path.startsWith('subscriptions')) return send({ data: [] });
    return send({ error: { message: `unknown ${path}` } }, 404);
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  const base = () => `http://127.0.0.1:${(server.address() as { port: number }).port}`;

  /** The person pays; no event is sent. */
  const finish = (sid: string, paid = true) => {
    const s = sessions.get(sid);
    s.status = 'complete'; s.payment_status = paid ? 'paid' : 'unpaid';
    if (s.mode === 'subscription') { s.subscription = id('sub'); s.invoice = id('in'); intents.set(s.invoice, id('pi')); } else s.payment_intent = id('pi');
    return s;
  };
  const sign = (raw: string, secret: string, t = Math.floor(Date.now() / 1000)) => `t=${t},v1=${createHmac('sha256', secret).update(`${t}.${raw}`).digest('hex')},v0=junk`;
  const event = (type: string, object: unknown, created = Date.now()) => JSON.stringify({ id: id('evt'), type, created: Math.floor(created / 1000), data: { object } }, null, 2);
  const post = (raw: string, signature: string) => fetch(hook!.url, { method: 'POST', headers: { 'content-type': 'application/json; charset=utf-8', 'stripe-signature': signature }, body: raw });
  const emit = async (type: string, object: unknown, created?: number) => { const raw = event(type, object, created); return (await post(raw, sign(raw, hook!.secret))).status; };
  async function pay(sid: string) { return emit('checkout.session.completed', finish(sid)); }
  return { base, sessions, calls, intents, state, finish, sign, event, post, emit, pay, newId: id, hook: () => hook!, close: () => new Promise((ok) => { server.closeAllConnections(); server.close(ok); }) };
}
