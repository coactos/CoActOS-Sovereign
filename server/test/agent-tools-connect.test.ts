/** Connecting one's own AI tool (Claude, ChatGPT, …) to an agent whose keys stay on its sponsor's phone. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { SqliteDataSource } from '@p2p-trust-stack/core/db/sqlite-data-source.js';
import { AgentClient, InstanceClient, decodeLog, type AgentView } from '@coactos/client-core';
import { deviceWithVta } from '../scripts/device-sim.ts';
import { startInstance, type RunningInstance } from './helpers.ts';

let inst: RunningInstance;
type Dev = Awaited<ReturnType<typeof deviceWithVta>>;
let ada: Dev; // org admin
let grace: Dev; // member, brings her own agent
let id: string;
let role: string;
const LABEL = 'label-of-graces-agent';
const CLAUDE = 'https://claude.ai/api/mcp/auth_callback';

const api = () => new InstanceClient(inst.url);
const tok = (d: Dev) => d.client.accessToken(inst.url);
const agent = async (d: Dev = grace): Promise<AgentView> => (await api().agent(await tok(d), id)).agent;
const s256 = (v: string) => createHash('sha256').update(v).digest('base64url');
const json = async (r: Response) => ({ status: r.status, headers: r.headers, body: await r.json().catch(() => null) as any });
const rejects = (status: number, words?: RegExp) => (e: any) => { assert.equal(e.status, status, e.message); if (words) assert.match(e.message, words); return true; };

const post = (path: string, body: Record<string, string>) => fetch(`${inst.url}${path}`, { method: 'POST', redirect: 'manual', body: new URLSearchParams(body) });
const register = (redirect_uris: string[], client_name = 'Claude') =>
  fetch(`${inst.url}/oauth/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_name, redirect_uris }) }).then(json);
async function ask(redirect = CLAUDE, registered = [redirect], name = 'Claude') {
  const verifier = randomBytes(32).toString('base64url');
  const { body } = await register(registered, name);
  const q = { client_id: body.client_id as string, redirect_uri: redirect, response_type: 'code', code_challenge: s256(verifier), code_challenge_method: 'S256', resource: `${inst.url}/mcp`, state: 'st&te' };
  return { q, verifier };
}
const code = async (d: Dev = grace) => (await api().agentConnectCode(await tok(d), id)).code;
/** The whole way in, as a tool and its person go it. */
async function connect(redirect = CLAUDE, name = 'Claude') {
  const { q, verifier } = await ask(redirect, [redirect], name);
  const r = await post('/oauth/authorize', { ...q, code: await code() });
  assert.equal(r.status, 303, await r.text());
  const to = new URL(r.headers.get('location')!);
  const form = { grant_type: 'authorization_code', code: to.searchParams.get('code')!, redirect_uri: redirect, client_id: q.client_id, code_verifier: verifier, resource: `${inst.url}/mcp` };
  const t = await json(await post('/oauth/token', form));
  assert.equal(t.status, 200, JSON.stringify(t.body));
  return { q, to, form, tokens: t.body as { access_token: string; refresh_token: string; expires_in: number; token_type: string } };
}
const refresh = (c: { q: { client_id: string } }, refresh_token: string) => post('/oauth/token', { grant_type: 'refresh_token', refresh_token, client_id: c.q.client_id }).then(json);
const call = (token: string | null, method = 'tools/list', params: Record<string, unknown> = {}, headers: Record<string, string> = {}) =>
  fetch(`${inst.url}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', 'mcp-protocol-version': '2025-11-25', ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) }).then(json);
const sql = (q: string, p: unknown[] = []) => inst.env.db.query(q, p);
/** What the phone does each time: the agent's keys, from the person's own and what the server keeps. */
async function onPhone(d: Dev = grace) {
  const a = await agent(d);
  return new AgentClient(await d.vta.agentIdentity(new SqliteDataSource(':memory:'), a.keys!.label, { did: a.did, log: decodeLog(a.keys!.log) }));
}

before(async () => {
  inst = await startInstance('own.example.com');
  [ada, grace] = [await deviceWithVta('Ada'), await deviceWithVta('Grace')];
  await ada.client.useLink(await inst.setupLink('Own Co-op'), 'Ada');
  await grace.client.useLink((await api().createInvite(await tok(ada), { maxUses: 5 })).joinUrl, 'Grace');
  await api().setRule(await tok(ada), null, 'agent.sponsor', { actor_is_verified_member: true });
  const { link } = await api().createAgentLink(await tok(grace));
  await new AgentClient(await grace.vta.agentIdentity(new SqliteDataSource(':memory:'), LABEL)).connect(link, 'Pip', 'Helps Grace', LABEL);
  const waiting = (await api().agents(await tok(grace))).agents[0];
  id = waiting.id;
  assert.equal(waiting.keys?.label, LABEL, 'her phone can tell that it made this one');
  assert.equal(waiting.can.connect, false, 'not before she has signed');
  await assert.rejects(code(), rejects(403));
  await grace.client.signRequest(inst.url, waiting.toSign!);
  role = (await api().createRole(await tok(ada), { name: 'Scout', purpose: 'Look around', circleId: null } as never)).role.id;
});
after(() => inst.close());

test('an agent keeps an identity of its own, and only its sponsor’s phone has its keys', async () => {
  const a = await agent();
  assert.notEqual(a.did, grace.did);
  assert.equal(a.keys?.label, LABEL);
  assert.equal((await agent(ada)).keys, null, 'not even for an admin');
  await onPhone(); // works from what the server keeps
  const known = { did: a.did, log: decodeLog(a.keys!.log) };
  await assert.rejects(ada.vta.agentIdentity(new SqliteDataSource(':memory:'), LABEL, known), /does not hold the keys/);
  await assert.rejects(grace.vta.agentIdentity(new SqliteDataSource(':memory:'), 'another-label-entirely', known), /does not hold the keys/);
});

test('a tool finds out where to sign in', async () => {
  const no = await call(null, 'initialize');
  assert.equal(no.status, 401);
  const where = /resource_metadata="([^"]+)"/.exec(no.headers.get('www-authenticate')!)![1];
  const resource = await json(await fetch(where));
  assert.equal(resource.body.resource, `${inst.url}/mcp`);
  assert.deepEqual(resource.body.authorization_servers, [inst.url]);
  const server = (await json(await fetch(`${inst.url}/.well-known/oauth-authorization-server`))).body;
  assert.equal(server.issuer, inst.url);
  assert.deepEqual(server.code_challenge_methods_supported, ['S256']);
  for (const k of ['authorization_endpoint', 'token_endpoint', 'registration_endpoint']) assert.ok(server[k].startsWith(inst.url), k);
});

test('Claude connects, works as the agent, and what it does is on record', async () => {
  const { q, to, tokens } = await connect();
  assert.equal(to.origin + to.pathname, CLAUDE);
  assert.equal(to.searchParams.get('state'), q.state);
  assert.equal(to.searchParams.get('iss'), inst.url);
  assert.equal(tokens.token_type, 'Bearer');
  const hello = await call(tokens.access_token, 'initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'x', version: '1' } });
  assert.equal(hello.status, 200);
  assert.ok((await call(tokens.access_token)).body.result.tools.length > 5);

  // A role is offered; its sponsor is told, and accepts it on the phone with the agent's own signature.
  const { offer } = await api().offerRole(await tok(ada), role, (await agent()).did);
  await ada.client.signRequest(inst.url, offer.ceremonyId);
  const told = (await api().notifications(await tok(grace))).notifications.find((n) => /Pip is offered the role Scout/.test(n.title));
  assert.equal(told?.link, `agent/${id}`);
  const phone = await onPhone();
  const open = (await phone.me(inst.url)).roles.find((r) => r.status === 'offered')!;
  await phone.acceptRole(inst.url, open.ceremonyId!);
  const mine = await call(tokens.access_token, 'tools/call', { name: 'my_roles', arguments: {} });
  assert.equal(mine.body.result.structuredContent.roles[0].name, 'Scout');
  await call(tokens.access_token, 'tools/call', { name: 'raise_tension', arguments: { title: 'Too quiet', description: 'Nobody writes' } });
  const [did] = (await api().agentActivity(await tok(grace), id)).actions;
  assert.equal(did.tool, 'raise_tension');
  assert.equal(did.sponsor, 'Grace');
  const log = (await api().auditLog(await tok(ada))).entries;
  assert.ok(log.some((e: any) => e.route === '/mcp' && e.params.tool === 'raise_tension' && e.sponsor === 'Grace'));
  assert.ok(log.some((e: any) => e.route === '/oauth/authorize' && e.params.id === id && e.params.tool === 'Claude'));

  const [t] = (await agent()).tools;
  assert.deepEqual([t.name, t.where], ['Claude', 'claude.ai']);
  assert.ok(t.lastUsedAt);
});

test('its sign-in opens the agent’s tools and nothing else', async () => {
  const { tokens } = await connect();
  const h = { authorization: `Bearer ${tokens.access_token}` };
  for (const path of ['/api/v1/me', '/api/v1/org/members', '/api/v1/agent/me', '/api/v1/agent/credentials']) assert.equal((await fetch(`${inst.url}${path}`, { headers: h })).status, 401, path);
  assert.equal((await fetch(`${inst.url}/api/v1/agent/mcp`, { method: 'POST', headers: { ...h, 'content-type': 'application/json' }, body: '{}' })).status, 401);
  assert.equal((await call(tokens.refresh_token)).status, 401, 'a refresh token is no access token');
  assert.equal((await call(await tok(grace))).status, 401, 'nor is a person’s');
  assert.equal((await call(`${tokens.access_token.slice(0, -2)}xx`)).status, 401);
  const [head, , seal] = tokens.access_token.split('.');
  assert.equal((await call(`${head}.9999999999.${seal}`)).status, 401, 'its end cannot be moved');
  assert.equal((await call(tokens.access_token, 'tools/list', {}, { origin: 'https://evil.example' })).status, 403);
  assert.equal((await call(tokens.access_token, 'tools/list', {}, { origin: 'https://claude.ai' })).status, 200);
});

test('the page says who asks and where the answer goes, and lets its form lead nowhere else', async () => {
  const { q } = await ask(CLAUDE, [CLAUDE], '<b>Claude</b>');
  const r = await fetch(`${inst.url}/oauth/authorize?${new URLSearchParams(q)}`);
  const page = await r.text();
  assert.equal(r.status, 200);
  assert.match(page, /<strong>claude\.ai<\/strong>/);
  assert.ok(page.includes('&lt;b&gt;Claude') && !page.includes('<b>Claude'));
  assert.match(r.headers.get('content-security-policy')!, /form-action 'self' https:\/\/claude\.ai;/);
  assert.equal(r.headers.get('x-frame-options'), 'DENY');
  assert.equal(r.headers.get('cross-origin-opener-policy'), 'unsafe-none');
  assert.equal((await fetch(inst.url)).headers.get('cross-origin-opener-policy'), 'same-origin');
  const cancel = new URL(/<a href="([^"]+)">Cancel/.exec(page)![1].replaceAll('&amp;', '&'));
  assert.deepEqual([cancel.origin, cancel.searchParams.get('error'), cancel.searchParams.get('iss')], ['https://claude.ai', 'access_denied', inst.url]);
});

test('what is wrong with a request is said on the page and never sent on', async () => {
  const { q } = await ask();
  const bad: Array<Record<string, string>> = [
    { client_id: 'made-up' }, { client_id: `${q.client_id.slice(0, -3)}abc` }, { redirect_uri: 'https://evil.example/cb' }, { redirect_uri: `${CLAUDE}/more` },
    { code_challenge_method: 'plain' }, { code_challenge: 'short' }, { response_type: 'token' }, { resource: 'https://other.example/mcp' },
  ];
  for (const change of bad) {
    const r = await fetch(`${inst.url}/oauth/authorize?${new URLSearchParams({ ...q, ...change })}`, { redirect: 'manual' });
    assert.equal(r.status, 400, JSON.stringify(change));
    assert.equal(r.headers.get('location'), null);
    assert.equal((await post('/oauth/authorize', { ...q, ...change, code: await code() })).status, 400);
  }
  assert.equal((await agent()).tools.length, (await agent(ada)).tools.length);
});

test('tools may be told to answer only to websites over https and to programs on the person’s computer', async () => {
  for (const u of ['http://evil.example/cb', 'javascript:alert(1)', 'data:text/html,x', 'file:///etc/passwd', 'https://a.example/#x', 'https://u:p@a.example/', 'intent://x', 'nonsense']) {
    assert.equal((await register([u])).body.error, 'invalid_redirect_uri', u);
  }
  assert.equal((await register([])).status, 400);
  for (const u of ['http://localhost/callback', 'http://127.0.0.1:33418/', 'cursor://anysphere.cursor-mcp/oauth/callback', 'com.example.app:/cb']) assert.equal((await register([u])).status, 201, u);
  // A program picks another port each time.
  const { q } = await ask('http://localhost:51234/callback', ['http://localhost/callback'], 'Claude Code');
  const r = await fetch(`${inst.url}/oauth/authorize?${new URLSearchParams(q)}`);
  assert.equal(r.status, 200);
  assert.match(await r.text(), /a program on this computer/);
  assert.equal((await fetch(`${inst.url}/oauth/authorize?${new URLSearchParams({ ...q, redirect_uri: 'http://localhost:51234/other' })}`)).status, 400);
  await connect('cursor://anysphere.cursor-mcp/oauth/callback', 'Cursor');
  assert.match((await agent()).tools[0].where, /cursor/);
});

test('a code from the app is for its sponsor, works once, and only the latest one', async () => {
  await assert.rejects(code(ada), rejects(403, /Only the person who answers/));
  const { q } = await ask();
  const first = await code();
  const second = await code();
  const wrong = await post('/oauth/authorize', { ...q, code: first });
  assert.equal(wrong.status, 400);
  assert.match(await wrong.text(), /not right, or it has expired/);
  assert.equal((await post('/oauth/authorize', { ...q, code: ` ${second.toLowerCase().replace('-', ' ')} ` })).status, 303, 'spaces and small letters do not matter');
  assert.equal((await post('/oauth/authorize', { ...q, code: second })).status, 400);
  const old = await code();
  await sql('UPDATE app.agent_connect_codes SET expires_at = $1', [new Date(Date.now() - 1000)]);
  assert.equal((await post('/oauth/authorize', { ...q, code: old })).status, 400);
});

test('the sign-in a tool fetches needs its own secret and works once; twice ends the connection', async () => {
  const { q, verifier } = await ask();
  const grant = async () => new URL((await post('/oauth/authorize', { ...q, code: await code() })).headers.get('location')!).searchParams.get('code')!;
  const form = { grant_type: 'authorization_code', code: await grant(), redirect_uri: CLAUDE, client_id: q.client_id, code_verifier: verifier };
  const other = (await register([CLAUDE], 'Other')).body.client_id;
  for (const change of [{ code_verifier: randomBytes(32).toString('base64url') }, { redirect_uri: 'https://claude.ai/x' }, { client_id: other }, { code: 'x' }]) {
    const r = await json(await post('/oauth/token', { ...form, ...change }));
    assert.deepEqual([r.status, r.body.error], [400, 'invalid_grant'], JSON.stringify(change));
  }
  const t = await json(await post('/oauth/token', form));
  assert.equal(t.status, 200);
  assert.equal(t.headers.get('cache-control'), 'no-store');
  assert.equal((await call(t.body.access_token)).status, 200);
  assert.equal((await json(await post('/oauth/token', form))).body.error, 'invalid_grant');
  assert.equal((await call(t.body.access_token)).status, 401);
  const late = { ...form, code: await grant() };
  await sql('UPDATE app.agent_connections SET grant_until = $1 WHERE opened_at IS NULL', [new Date(Date.now() - 1000)]);
  assert.equal((await json(await post('/oauth/token', late))).body.error, 'invalid_grant');
  assert.equal((await json(await post('/oauth/token', { grant_type: 'password' }))).body.error, 'unsupported_grant_type');
});

test('a refresh token changes at each use; a lost answer can be asked for again, an old one ends the connection', async () => {
  const c = await connect();
  const two = await refresh(c, c.tokens.refresh_token);
  assert.equal(two.status, 200);
  assert.notEqual(two.body.refresh_token, c.tokens.refresh_token);
  assert.equal((await refresh(c, c.tokens.refresh_token)).body.refresh_token, two.body.refresh_token, 'the answer was lost');
  const three = await refresh(c, two.body.refresh_token);
  assert.equal((await call(three.body.access_token)).status, 200);
  assert.equal((await refresh(c, c.tokens.refresh_token)).body.error, 'invalid_grant', 'two steps back');
  assert.equal((await refresh(c, three.body.refresh_token)).body.error, 'invalid_grant', 'and that ended it');
  assert.equal((await call(three.body.access_token)).status, 401);

  const late = await connect();
  await refresh(late, late.tokens.refresh_token);
  await sql('UPDATE app.agent_connections SET refreshed_at = $1 WHERE closed_at IS NULL', [new Date(Date.now() - 5 * 60_000)]);
  assert.equal((await refresh(late, late.tokens.refresh_token)).body.error, 'invalid_grant', 'too late to be a lost answer');

  const idle = await connect();
  await sql('UPDATE app.agent_connections SET refreshed_at = $1 WHERE closed_at IS NULL', [new Date(Date.now() - 91 * 86_400_000)]);
  assert.equal((await refresh(idle, idle.tokens.refresh_token)).body.error, 'invalid_grant');
});

test('at most five tools, and each can be disconnected by the sponsor or an admin', async () => {
  for (const t of (await agent()).tools) await api().disconnectAgentTool(await tok(grace), id, t.id);
  assert.equal((await agent()).tools.length, 0);
  const all = [];
  for (let i = 0; i < 5; i += 1) all.push(await connect());
  const { q } = await ask();
  const full = await post('/oauth/authorize', { ...q, code: await code() });
  assert.equal(full.status, 400);
  assert.match(await full.text(), /5 AI tools already/);
  const list = (await agent(ada)).tools;
  await api().disconnectAgentTool(await tok(ada), id, list[0].id); // the latest
  assert.equal((await call(all[4].tokens.access_token)).status, 401);
  assert.equal((await refresh(all[4], all[4].tokens.refresh_token)).body.error, 'invalid_grant');
  assert.equal((await call(all[0].tokens.access_token)).status, 200);
  await assert.rejects(api().disconnectAgentTool(await tok(grace), id, list[0].id), rejects(404));
});

test('pausing stops its tools at once and keeps them; someone’s own agent leaves with them, and nobody else takes it over', async () => {
  const [c] = [await connect()];
  await api().changeAgent(await tok(grace), id, 'pause');
  const no = await call(c.tokens.access_token);
  assert.equal(no.status, 403);
  assert.match(no.body.error.message, /paused/);
  const next = await refresh(c, c.tokens.refresh_token);
  assert.equal(next.status, 200, 'a pause does not make the tool forget its sign-in');
  await api().changeAgent(await tok(grace), id, 'resume');
  assert.equal((await call(next.body.access_token)).status, 200);

  assert.deepEqual([(await agent()).outside, (await agent()).can.stepBack], [true, false]);
  await sql("UPDATE app.agent_sponsorships SET valid_until = $2 WHERE identity_uuid = $1 AND status = 'active'", [id, new Date(Date.now() - 1000)]);
  assert.deepEqual([(await agent(ada)).state, (await agent(ada)).can.sponsor, (await agent()).can.sponsor], ['unsponsored', false, true]);
  await assert.rejects(api().sponsorAgent(await tok(ada), id), rejects(409));
  await api().changeAgent(await tok(grace), id, 'step-back');
  assert.equal((await agent(ada)).state, 'ended');
  assert.equal((await call(next.body.access_token)).status, 401);
  assert.equal((await refresh(c, next.body.refresh_token)).body.error, 'invalid_grant');
});

test('one agent of one’s own in two organizations: the same identity, and everything else apart', async () => {
  const other = await startInstance('second.example.com');
  try {
    const there = new InstanceClient(other.url);
    await grace.client.useLink(await other.setupLink('Second Co-op'), 'Grace');
    const theirs = () => grace.client.accessToken(other.url);
    const db = () => new SqliteDataSource(':memory:');
    const pip = new AgentClient(await grace.vta.agentIdentity(db(), 'label-of-a-shared-agent'));
    const known = { did: await pip.did(), log: decodeLog(await pip.log()) };
    const join = async (a: InstanceClient, token: string, url: string) => {
      const me = new AgentClient(await grace.vta.agentIdentity(db(), 'label-of-a-shared-agent', known)); // as the phone does it, each time anew
      await me.connect((await a.createAgentLink(token)).link, 'Pip', 'Helps Grace', 'label-of-a-shared-agent');
      const x = (await a.agents(token)).agents.find((y) => y.did === known.did)!;
      await grace.client.signRequest(url, x.toSign!);
      return x.id;
    };
    const here = await join(api(), await tok(grace), inst.url);
    await join(there, await theirs(), other.url);
    await assert.rejects(join(there, await theirs(), other.url), rejects(409));
    const me = new AgentClient(await grace.vta.agentIdentity(db(), 'label-of-a-shared-agent', known));
    assert.deepEqual([(await me.me(inst.url)).organization, (await me.me(other.url)).organization], ['Own Co-op', 'Second Co-op']);
    assert.doesNotMatch(JSON.stringify((await there.agents(await theirs())).agents), /own\.example|Own Co-op/);
    await api().changeAgent(await tok(grace), here, 'end');
    await assert.rejects(me.me(inst.url));
    assert.equal((await me.me(other.url)).name, 'Pip', 'leaving one changes nothing in the other');
    await join(api(), await tok(grace), inst.url); // and it can come back
  } finally { await other.close(); }
});

test('codes cannot be guessed by trying many', async () => {
  const strict = await startInstance('strict.example.com', { requestsPerMinute: 600 });
  try {
    const seen = new Set<number>();
    for (let i = 0; i < 22; i += 1) seen.add((await fetch(`${strict.url}/oauth/authorize`, { method: 'POST', body: new URLSearchParams({ code: 'AAAA-AAAA' }) })).status);
    assert.deepEqual([...seen], [400, 429]);
  } finally { await strict.close(); }
});
