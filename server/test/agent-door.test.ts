/** The agent door: the protocol, working inside a role, and everything an agent must not be able to do through it. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { AgentClient, InstanceClient, type McpMessage } from '@coactos/client-core';
import { due } from '../src/agents/agent-tools.ts';
import { deviceWithVta } from '../scripts/device-sim.ts';
import { startInstance, type RunningInstance } from './helpers.ts';

let inst: RunningInstance;
type Dev = Awaited<ReturnType<typeof deviceWithVta>>;
type Bot = Dev & { agent: AgentClient };
let ada: Dev; // org admin and admin of both groups
let grace: Dev; // member of the studio, sponsors the agent
let bot: Bot;
let botId: string;
let studio: string;
let vault: string; // a group the agent is not in
let role: string;

const M = 'io.modelcontextprotocol/';
const api = () => new InstanceClient(inst.url);
const tok = (d: Dev) => d.client.accessToken(inst.url);
const door = () => `${inst.url}/api/v1/agent/mcp`;
const meta = { [`${M}protocolVersion`]: '2026-07-28', [`${M}clientCapabilities`]: {} };

/** Raw, so that headers and body can disagree. */
async function post(body: unknown, headers: Record<string, string> = {}, token?: string) {
  const r = await fetch(door(), { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token ?? await bot.agent.accessToken(inst.url)}`, ...headers }, body: JSON.stringify(body) });
  const text = await r.text();
  return { status: r.status, headers: r.headers, body: (text ? JSON.parse(text) : null) as McpMessage | null };
}
const send = (method: string, params: Record<string, unknown> = {}) => bot.agent.mcp(inst.url, { jsonrpc: '2.0', id: 1, method, params: { ...params, _meta: meta } });
async function use(name: string, args: Record<string, unknown> = {}): Promise<Record<string, any>> {
  const a = await send('tools/call', { name, arguments: args });
  assert.ok(a?.result, JSON.stringify(a));
  assert.equal(a.result.isError, false, a.result.content[0].text);
  assert.deepEqual(JSON.parse(a.result.content[0].text), a.result.structuredContent);
  return a.result.structuredContent;
}
async function refused(name: string, args: Record<string, unknown>, words: RegExp) {
  const a = await send('tools/call', { name, arguments: args });
  assert.equal(a?.result?.isError, true, `${name} was not refused: ${JSON.stringify(a)}`);
  assert.match(a!.result.structuredContent.error, words);
}
const activity = async (d: Dev = grace) => (await api().agentActivity(await tok(d), botId)).actions;
const told = async (d: Dev, re: RegExp) => (await api().notifications(await tok(d))).notifications.filter((n) => re.test(n.title));

before(async () => {
  inst = await startInstance('door.example.com');
  [ada, grace] = [await deviceWithVta('Ada'), await deviceWithVta('Grace')];
  await ada.client.useLink(await inst.setupLink('Door Co-op'), 'Ada');
  await grace.client.useLink((await api().createInvite(await tok(ada), { maxUses: 5 })).joinUrl, 'Grace');
  await api().setRule(await tok(ada), null, 'agent.sponsor', { actor_is_verified_member: true });
  studio = (await api().createCircle(await tok(ada), { name: 'Studio', kind: 'team' })).circle.id;
  vault = (await api().createCircle(await tok(ada), { name: 'Vault', kind: 'team' })).circle.id;
  await api().addCircleMember(await tok(ada), studio, grace.did);
  const d = await deviceWithVta('Scribe');
  bot = { ...d, agent: new AgentClient(d.vta) };
  await bot.agent.connect((await api().createAgentLink(await tok(grace))).link, 'Scribe', 'Writes');
  const a = (await api().agents(await tok(grace))).agents.find((x) => x.did === bot.did)!;
  botId = a.id;
  await grace.client.signRequest(inst.url, a.toSign!);
  for (const c of [studio]) await api().createWorkboard(await tok(ada), c, { name: 'Board', columns: [{ id: 'todo', name: 'To Do', order: 0 }, { id: 'doing', name: 'Doing', order: 1 }, { id: 'done', name: 'Done', order: 2 }] } as never);
  await api().createWorkboard(await tok(ada), vault, { name: 'Vault board', columns: [{ id: 'todo', name: 'To Do', order: 0 }, { id: 'done', name: 'Done', order: 1 }] } as never);
});
after(async () => { await inst.close(); });

async function giveRole(name: string, extra: Record<string, unknown> = {}, circleId: string | null = studio): Promise<string> {
  const r = (await api().createRole(await tok(ada), { circleId, name, purpose: `${name} work`, ...extra } as never)).role;
  const offer = await api().offerRole(await tok(ada), r.id, bot.did);
  await ada.client.signRequest(inst.url, (offer as any).assignments.find((x: any) => x.did === bot.did).ceremonyId);
  const mine = (await bot.agent.me(inst.url)).roles.find((x) => x.name === name)!;
  await bot.agent.acceptRole(inst.url, mine.ceremonyId!);
  return r.id;
}

test('the current protocol: discovery, headers that agree with the message, and plain errors', async () => {
  const d = (await send('server/discover'))!.result;
  assert.equal(d.resultType, 'complete');
  assert.ok(d.supportedVersions.includes('2026-07-28') && d.capabilities.tools && d.instructions);
  const list = (await send('tools/list'))!.result;
  assert.ok(list.ttlMs > 0 && list.cacheScope === 'private');
  const names = list.tools.map((t: any) => t.name);
  assert.ok(names.includes('my_roles') && names.includes('object_to_decision'));
  assert.ok(!names.some((n: string) => /vote|sign|rule|member|pay|chat/.test(n)), names.join());
  for (const t of list.tools) assert.equal(t.inputSchema.type, 'object');

  const headers = { 'mcp-protocol-version': '2026-07-28', 'mcp-method': 'tools/list' };
  const msg = { jsonrpc: '2.0', id: 7, method: 'tools/list', params: { _meta: meta } };
  assert.equal((await post(msg, headers)).status, 200);
  const code = async (b: unknown, h: Record<string, string>) => { const r = await post(b, h); return [r.status, r.body?.error?.code]; };
  assert.deepEqual(await code(msg, { ...headers, 'mcp-method': 'tools/call' }), [400, -32020]);
  assert.deepEqual(await code(msg, { 'mcp-method': 'tools/list' }), [400, -32020]);
  assert.deepEqual(await code({ ...msg, params: {} }, headers), [400, -32602]);
  const old = { ...meta, [`${M}protocolVersion`]: '1900-01-01' };
  assert.deepEqual(await code({ ...msg, params: { _meta: old } }, { ...headers, 'mcp-protocol-version': '1900-01-01' }), [400, -32022]);
  assert.deepEqual(await code({ ...msg, method: 'resources/list' }, { ...headers, 'mcp-method': 'resources/list' }), [404, -32601]);
  assert.deepEqual(await code([msg], headers), [400, -32600]);
  assert.equal((await send('tools/call', { name: 'cast_vote', arguments: {} }))!.error.code, -32602);
  assert.equal((await fetch(door(), { headers: { authorization: 'Bearer x' } })).status, 405);
});

test('earlier editions, which open with initialize, work too', async () => {
  const hello = await post({ jsonrpc: '2.0', id: 0, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } });
  assert.equal(hello.body!.result.protocolVersion, '2025-06-18');
  assert.equal(hello.headers.get('mcp-session-id'), null);
  const h = { 'mcp-protocol-version': '2025-06-18' };
  assert.equal((await post({ jsonrpc: '2.0', method: 'notifications/initialized' }, h)).status, 202);
  assert.ok((await post({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, h)).body!.result.tools.length > 10);
  assert.equal((await post({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'my_roles' } }, h)).body!.result.isError, false);
  assert.deepEqual((await post({ jsonrpc: '2.0', id: 3, method: 'ping' }, h)).body!.result, {});
});

test('only an agent’s own sign-in opens the door, and not from another website', async () => {
  const msg = { jsonrpc: '2.0', id: 1, method: 'tools/list' };
  const none = await post(msg, {}, 'nonsense');
  assert.equal(none.status, 401);
  assert.equal(none.headers.get('www-authenticate'), 'Bearer');
  assert.equal((await post(msg, {}, await tok(ada))).status, 401);
  assert.equal((await post(msg, { origin: 'https://evil.example' })).status, 403);
  assert.equal((await post(msg, { origin: inst.url })).status, 200);
});

test('without a role an agent can do nothing; with one it learns what the role is for', async () => {
  await refused('list_tasks', {}, /hold no role/);
  await api().addCircleMember(await tok(ada), studio, bot.did);
  await refused('raise_tension', { title: 'x', description: 'y' }, /hold no role/);
  role = await giveRole('Reporter', { responsibilities: ['Weekly summary'], spendingAuthority: true, spendingCapMinor: 10_000, spendingCapPeriod: 'monthly', approvals: ['task.complete'] });
  const me = await use('my_roles');
  assert.equal(me.answersForYou, 'Grace');
  assert.equal(me.roles.length, 1);
  assert.deepEqual([me.roles[0].name, me.roles[0].group, me.roles[0].spending.limit, me.roles[0].needsApproval], ['Reporter', 'Studio', 100, ['any expense', 'finishing a task']]);
  await refused('list_tasks', { role: 'Treasurer' }, /do not hold that role/);
  await refused('list_tasks', { rolle: 'Reporter' }, /takes no “rolle”/);
  await refused('read_task', {}, /needs “task_id”/);
});

test('its tasks: reading, commenting, moving, and asking to finish', async () => {
  const mine = (await api().createTask(await tok(ada), studio, { name: 'Summary', roleId: role } as never)).task;
  const other = (await api().createTask(await tok(ada), studio, { name: 'Paint the door' } as never)).task;
  const hidden = (await api().createTask(await tok(ada), vault, { name: 'Secret' } as never)).task;
  assert.deepEqual((await use('list_tasks')).tasks.map((t: any) => t.name), ['Summary']);
  assert.equal((await use('list_tasks', { which: 'all' })).tasks.length, 2);
  await refused('read_task', { task_id: hidden.id }, /No such task/);
  await refused('comment_on_task', { task_id: hidden.id, text: 'hi' }, /No such task/);
  await refused('update_task', { task_id: other.id, status: 'Doing' }, /not given to you/);
  await refused('update_task', { task_id: mine.id, status: 'Nowhere' }, /must be one of: To Do, Doing, Done/);

  await use('update_task', { task_id: mine.id, status: 'doing', actual_hours: 1.5 });
  await use('comment_on_task', { task_id: mine.id, text: 'Half way.' });
  const { comments } = await api().taskComments(await tok(grace), studio, mine.id);
  assert.deepEqual([comments[0].author.displayName, comments[0].author.agent, comments[0].mine], ['Scribe', true, false]);
  assert.equal((await told(ada, /Scribe \(AI agent\) commented on “Summary”/)).length, 1);
  await assert.rejects(api().removeTaskComment(await tok(grace), studio, mine.id, comments[0].id), /Only the person who wrote/);
  await assert.rejects(api().taskComments(await tok(grace), vault, hidden.id), /not a member/);

  const asked = await use('update_task', { task_id: mine.id, status: 'Done' });
  assert.equal(asked.status, 'waiting for approval');
  assert.equal(asked.taskStatus, 'Doing');
  assert.equal((await told(grace, /asks to finish “Summary”/)).length, 1, 'its sponsor hears');
  const [r] = (await api().roleRequests(await tok(ada))).requests;
  assert.ok(r.canDecide && r.requestedBy.agent);
  assert.ok(!(await api().roleRequests(await tok(grace))).requests.length, 'a sponsor who defines no roles does not decide');
  await api().answerRoleRequest(await tok(ada), r.id, true);
  assert.equal((await use('read_task', { task_id: mine.id })).finished, true);
  assert.equal((await use('my_requests')).requests[0].status, 'approved');
});

test('a task given to it by name where it holds no role: it can work on that one, and on nothing else there', async () => {
  const cellar = (await api().createCircle(await tok(ada), { name: 'Cellar', kind: 'team' })).circle.id;
  await api().createWorkboard(await tok(ada), cellar, { name: 'Shelves', columns: [{ id: 'todo', name: 'To Do', order: 0 }, { id: 'done', name: 'Done', order: 1 }] } as never);
  await api().addCircleMember(await tok(ada), cellar, bot.did);
  const given = (await api().createTask(await tok(ada), cellar, { name: 'Count the jars', assignees: [bot.did] } as never)).task;
  const other = (await api().createTask(await tok(ada), cellar, { name: 'Lock the door' } as never)).task;
  const wide = (await api().createTask(await tok(ada), 'org', { name: 'Greet everyone', assignees: [bot.did] } as never)).task;
  const mine = (await use('list_tasks')).tasks;
  assert.deepEqual(mine.filter((t: any) => t.group).map((t: any) => [t.name, t.group, t.yours]).sort(), [['Count the jars', 'Cellar', true], ['Greet everyone', 'the whole organization', true]]);
  assert.equal((await use('read_task', { task_id: given.id })).group, 'Cellar');
  await refused('read_task', { task_id: other.id }, /No such task/);
  await use('comment_on_task', { task_id: given.id, text: 'Twelve.' });
  assert.equal((await use('update_task', { task_id: given.id, status: 'Done' })).taskStatus, 'Done');
  await use('comment_on_task', { task_id: wide.id, text: 'Hello.' });
  const seen = async (d: Dev) => (await activity(d)).filter((x) => /jars|everyone/.test(x.about)).map((x) => [x.about, x.circleName]);
  assert.deepEqual(await seen(ada), [['Greet everyone', null], ['Count the jars', 'Cellar'], ['Count the jars', 'Cellar']]);
  assert.deepEqual(await seen(grace), [['Greet everyone', null]], 'its sponsor is not in the Cellar');
  await api().updateTask(await tok(ada), 'org', wide.id, { assignees: [] } as never);
  await refused('comment_on_task', { task_id: wide.id, text: 'Again.' }, /No such task/);
  await api().deleteTask(await tok(ada), 'org', wide.id);
  await api().removeCircleMember(await tok(ada), cellar, bot.did);
  await refused('read_task', { task_id: given.id }, /No such task/);
});

test('it creates tasks for itself, a person or a role, and changes only the ones it created', async () => {
  const here = await use('list_people');
  assert.deepEqual(here.people.map((p: any) => [p.name, Boolean(p.aiAgent), Boolean(p.you)]), [['Ada', false, false], ['Grace', false, false], ['Scribe', true, true]]);
  assert.deepEqual(here.roles.map((r: any) => [r.name, r.heldBy]), [['Reporter', ['Scribe']]]);
  assert.deepEqual((await use('list_workboards')).workboards.map((b: any) => [b.name, b.statuses]), [['Board', ['To Do', 'Doing', 'Done']]]);

  const made = await use('create_task', { name: 'Ask the printer', description: 'What does A3 cost?', priority: 'high', due_date: '2030-02-01', assign_to: 'grace' });
  const seen = (await api().tasks(await tok(grace), studio)).tasks.find((t) => t.id === made.task)!;
  assert.deepEqual([seen.name, seen.status, seen.priority, seen.dueDate?.slice(0, 10), seen.assignees.map((a) => a.did)], ['Ask the printer', 'To Do', 'high', '2030-02-01', [grace.did]]);
  assert.equal((await told(grace, /You have a task: Ask the printer/)).length, 1);
  await refused('update_task', { task_id: made.task, status: 'Done' }, /not given to you/);
  await use('update_task', { task_id: made.task, name: 'Ask two printers', assign_to: 'me' });
  await use('update_task', { task_id: made.task, status: 'Doing', actual_hours: 1 });
  const now = await use('read_task', { task_id: made.task });
  assert.deepEqual([now.name, now.status, now.yours, now.description], ['Ask two printers', 'Doing', true, 'What does A3 cost?']);

  const forRole = await use('create_task', { name: 'Monthly summary', assign_to_role: 'Reporter', workboard: 'board' });
  assert.equal((await use('update_task', { task_id: forRole.task, status: 'Done' })).status, 'waiting for approval', 'making the task itself is no way round the approval');
  await use('withdraw_request', { approval_id: (await use('my_requests')).requests.find((r: any) => r.status === 'waiting for approval').id });
  const theirs = (await api().createTask(await tok(ada), studio, { name: 'Ours', roleId: role } as never)).task;
  await refused('update_task', { task_id: theirs.id, definition_of_done: 'Nothing' }, /only for tasks you created/);

  await refused('create_task', { name: 'x', assign_to: 'Nobody' }, /no person called/);
  await refused('create_task', { name: 'x', workboard: 'Vault board' }, /no workboard called/);
  await refused('create_task', { name: 'x', due_date: '2030-02-31' }, /YYYY-MM-DD/);
  await refused('create_task', { name: 'x', priority: 'huge' }, /must be one of/);
});

test('spending is only ever asked for, even within the limit', async () => {
  const spent = async () => (await api().financeTransactions(await tok(ada), { circleId: studio })).transactions.length;
  const out = await use('request_spending', { amount: 12.5, what_for: 'Paper' });
  assert.equal(out.status, 'waiting for approval');
  assert.equal(await spent(), 0);
  assert.equal((await activity())[0].about, '12.50 USD for Paper');
  await refused('request_spending', { amount: 0, what_for: 'x' }, /above 0/);
  await refused('request_spending', { amount: 1.005, what_for: 'x' }, /two decimals/);
  await api().answerRoleRequest(await tok(ada), out.request, true);
  assert.equal(await spent(), 1);
  const second = await use('request_spending', { amount: 5, what_for: 'Ink' });
  await use('withdraw_request', { approval_id: second.request });
  for (let i = 0; i < 5; i++) await use('request_spending', { amount: 1, what_for: `Pin ${i}` });
  await refused('request_spending', { amount: 1, what_for: 'One more' }, /5 of your requests are still waiting/);
  for (const r of (await api().roleRequests(await tok(ada))).requests) await api().answerRoleRequest(await tok(ada), r.id, false);
  assert.equal(await spent(), 1);
});

test('it reads the finances and metrics its group may read, and puts points on the agenda', async () => {
  await api().createTransaction(await tok(ada), { circleId: studio, kind: 'revenue', amountMinor: 5000, description: 'Sale', occurredOn: '2026-12-01' } as never);
  const f = await use('read_finances');
  assert.deepEqual([f.revenue, f.latest.find((x: any) => x.description === 'Sale').amount, f.roleLimits[0].role], [50, 50, 'Reporter']);
  await api().setRule(await tok(ada), studio, 'finance.view', { actor_is_group_admin: true });
  await refused('read_finances', {}, /Not allowed/);
  await api().setRule(await tok(ada), studio, 'finance.view', null);
  assert.equal((await use('read_metrics', { period: 'year' })).period, 'year');

  const soon = new Date(Date.now() + 3 * 86_400_000).toISOString();
  const make = async (circleId: string) => api().scheduleMeeting(await tok(ada), { circleId, audience: 'group', kind: 'tactical', title: `Weekly ${circleId === studio ? 'studio' : 'vault'}`, startsAt: soon, durationMinutes: 30, timezone: 'UTC' } as never);
  const [ours, hidden] = [(await make(studio)).meeting.id, (await make(vault)).meeting.id];
  const [m, ...more] = (await use('list_meetings')).meetings;
  assert.deepEqual([m.id, more.length], [ours, 0]);
  await use('add_to_agenda', { meeting_id: ours, occurrence: m.occurrence, title: 'Paper prices', description: 'They went up.' });
  assert.deepEqual((await use('read_meeting', { meeting_id: ours, occurrence: m.occurrence })).agenda.map((a: any) => [a.title, a.proposedBy]), [['Paper prices', 'Scribe']]);
  await refused('add_to_agenda', { meeting_id: hidden, occurrence: m.occurrence, title: 'x' }, /No such coming meeting/);
});

test('documents: it drafts and revises its own, and only reads others', async () => {
  const made = await use('draft_document', { title: 'Week 1', content: 'Draft.', type: 'report' });
  const seen = (await api().documents(await tok(grace), studio)).documents.find((x) => x.id === made.document)!;
  assert.equal(seen.draftedBy, 'Scribe');
  await use('revise_document', { document_id: made.document, version: 1, content: 'Better.' });
  await refused('revise_document', { document_id: made.document, version: 1, content: 'Stale.' }, /changed since/);
  const theirs = (await api().createDocument(await tok(ada), studio, { title: 'Ours', content: 'x'.repeat(50_000) } as never)).document;
  const first = await use('read_document', { document_id: theirs.id });
  assert.equal((await use('read_document', { document_id: theirs.id, from: first.next })).content.length, 10_000);
  await refused('revise_document', { document_id: theirs.id, version: 1, title: 'Mine' }, /drafted yourself/);
  const secret = (await api().createDocument(await tok(ada), vault, { title: 'Secret' } as never)).document;
  await refused('read_document', { document_id: secret.id }, /No such document/);
});

test('a proposal waits for a member, who then runs and signs it; the agent objects but takes no part', async () => {
  await refused('propose_decision', { title: 'A', proposal: 'B', type: 'advice' }, /must be one of/);
  const { decision } = await use('propose_decision', { title: 'Newsletter', proposal: 'Send one a month.' });
  let d = await api().decision(await tok(grace), decision);
  assert.equal(d.decision.proposedBy.agent, true);
  assert.ok(!d.participants.some((p) => p.did === bot.did), 'it is not one of the people deciding');
  assert.deepEqual([d.decision.status, d.you.canTakeOn, d.you.isRunner], ['draft', true, false]);
  await assert.rejects(api().decisionAction(await tok(grace), decision, 'start'), /Only the proposer or facilitator/);
  assert.equal((await told(ada, /proposes “Newsletter”/)).length, 1);
  d = await api().decisionAction(await tok(grace), decision, 'take-on');
  assert.deepEqual([d.you.isRunner, d.you.isProposer, d.you.canTakeOn], [true, true, false]);
  await assert.rejects(api().decisionAction(await tok(ada), decision, 'take-on'), /already taken/);
  await api().amendProposal(await tok(grace), decision, 'Send one every quarter.');
  await refused('object_to_decision', { decision_id: decision, reasons: 'Early' }, /not started/);
  d = await api().decisionAction(await tok(grace), decision, 'start');
  while (!d.steps.some((s) => s.positions && s.status === 'in_progress')) d = await api().decisionAction(await tok(grace), decision, 'advance');
  const { objection } = await use('object_to_decision', { decision_id: decision, reasons: 'Nobody has time in March.' });
  await refused('object_to_decision', { decision_id: decision, reasons: 'Again' }, /already have an open objection/);
  await use('comment_on_decision', { decision_id: decision, text: 'April works.', kind: 'suggestion' });
  d = await api().decision(await tok(grace), decision);
  assert.equal(d.objections[0].raisedBy.agent, true);
  assert.ok(d.you.finalizeBlockers.some((b) => /unresolved/.test(b)));
  await api().updateObjection(await tok(grace), objection, 'resolve', 'We start in April.');
  while (d.currentStepId !== d.steps.at(-1)!.id) d = await api().decisionAction(await tok(grace), decision, 'advance');
  d = await api().finalizeDecision(await tok(grace), decision, 'Quarterly, from April.', '');
  const rec = d.record!.record;
  assert.deepEqual([rec.proposedBy.aiAgent, rec.attestedBy.did], [true, grace.did]);
  await grace.client.signRequest(inst.url, d.record!.ceremony.id);
  assert.equal((await use('read_decision', { decision_id: decision })).outcome.decided, 'Quarterly, from April.');
});

test('the group’s own rules hold for it, and nothing of another group opens', async () => {
  await use('raise_tension', { title: 'Late minutes', description: 'They come a week late.' });
  assert.match((await api().tensions(await tok(grace), { circleId: studio })).tensions[0].raisedBy, /Scribe \(AI agent\)/);
  await api().setRule(await tok(ada), studio, 'tension.raise', { actor_is_group_admin: true });
  await refused('raise_tension', { title: 'Again', description: 'x' }, /Not allowed/);
  await api().setRule(await tok(ada), studio, 'tension.raise', null);
  // Being let into another group does not widen what its role reaches.
  await api().addCircleMember(await tok(ada), vault, bot.did);
  const d = await api().createDecision(await tok(ada), { circleId: vault, title: 'Hidden', proposal: 'x', decisionType: 'consent' });
  await refused('read_decision', { decision_id: d.decision.id }, /No such decision/);
  await refused('comment_on_decision', { decision_id: d.decision.id, text: 'x' }, /No such decision/);
  const all = await api().createDecision(await tok(ada), { title: 'Everyone', proposal: 'x', decisionType: 'consent' });
  await refused('object_to_decision', { decision_id: all.decision.id, reasons: 'x' }, /No such decision/);
  // The same request again is done once.
  const one = await use('raise_tension', { title: 'Once', description: 'x', request_id: 'a1' });
  const two = await use('raise_tension', { title: 'Once', description: 'x', request_id: 'a1' });
  assert.equal(two.tension, one.tension);
  assert.equal(two.repeated, true);
  await refused('comment_on_decision', { decision_id: 'x', text: 'y', request_id: 'a1' }, /something else/);
});

test('what it did is on record for its sponsor and admins, with who answered for it', async () => {
  const all = await activity();
  assert.ok(all.some((a) => a.tool === 'update_task' && a.outcome === 'waiting' && a.about === 'Summary' && a.sponsor === 'Grace' && a.role === 'Reporter'));
  assert.ok(all.some((a) => a.tool === 'update_task' && a.outcome === 'refused'));
  assert.ok(!all.some((a) => /^(list|read|my)_/.test(a.tool)), 'reading is not recorded');
  const outsider = await deviceWithVta('Olu');
  await outsider.client.useLink((await api().createInvite(await tok(ada), { maxUses: 1 })).joinUrl, 'Olu');
  await assert.rejects(activity(outsider), /sponsor or an organization admin/);
  const { entries } = await api().auditLog(await tok(ada), { did: bot.did });
  assert.ok(entries.some((e) => e.params.tool === 'raise_tension' && e.sponsor === 'Grace'));
  assert.ok(entries.some((e) => e.params.tool === 'update_task' && e.status === 403));
  assert.ok(!entries.some((e) => e.params.tool === 'list_tasks' && e.status === 200));
  // A sponsor outside the group sees that something happened, not what.
  await api().removeCircleMember(await tok(ada), studio, grace.did);
  assert.ok((await activity()).every((a) => a.about === '' && a.link === null && a.role === null));
  await api().addCircleMember(await tok(ada), studio, grace.did);
});

test('pausing it, or ending its role, closes the door at once', async () => {
  await api().changeAgent(await tok(grace), botId, 'pause');
  const stopped = await post({ jsonrpc: '2.0', id: 5, method: 'tools/list' });
  assert.deepEqual([stopped.status, stopped.body!.id, stopped.body!.error.message], [403, 5, 'This agent is paused.']);
  assert.match((await send('tools/list'))!.error.message, /paused/);
  await api().changeAgent(await tok(grace), botId, 'resume');
  await use('list_tasks');
  await api().archiveRole(await tok(ada), role);
  await refused('list_tasks', {}, /hold no role/);
});

test('with two roles it has to say which, and each reaches only its own group', async () => {
  const a = await giveRole('Archivist');
  await giveRole('Keeper', {}, vault);
  await refused('list_tasks', { which: 'all' }, /Say which role/);
  assert.ok(!(await use('list_tasks', { role: a, which: 'all' })).tasks.some((t: any) => t.name === 'Secret'));
  assert.ok((await use('list_tasks', { role: 'keeper', which: 'all' })).tasks.some((t: any) => t.name === 'Secret'));
  await refused('request_spending', { role: a, amount: 1, what_for: 'x' }, /no spending authority|not/i);
});

test('a group without a workboard gets one with its first task, and the organization’s tasks go to its log', async () => {
  const bare = (await api().createCircle(await tok(ada), { name: 'Bare', kind: 'project' })).circle.id;
  await api().addCircleMember(await tok(ada), bare, bot.did);
  await giveRole('Starter', {}, bare);
  await giveRole('Director', {}, null);
  await use('create_task', { role: 'Starter', name: 'First' });
  const { workboards } = await api().workboards(await tok(ada), bare);
  assert.deepEqual([workboards.length, workboards[0].name, workboards[0].taskPositions[0].task.name], [1, 'Tasks', 'First']);
  const empty = (await api().createCircle(await tok(ada), { name: 'Empty', kind: 'project' })).circle.id;
  await api().addCircleMember(await tok(ada), empty, grace.did);
  await assert.rejects(api().createTask(await tok(grace), empty, { name: 'x', makeBoard: true }), /no workboard yet/, 'only someone who may edit the group');
  assert.equal((await api().createTask(await tok(ada), empty, { name: 'x', makeBoard: true })).task.name, 'x');
  await use('create_task', { role: 'Director', name: 'For everyone', assign_to: 'Grace' });
  // A role for the whole organization, such as a CFO's, reads the organization's figures.
  assert.equal((await use('read_finances', { role: 'Director' })).currency, 'USD');
  await use('raise_tension', { role: 'Director', title: 'No newsletter', description: 'Nobody hears of us.' });
  await use('propose_decision', { role: 'Director', title: 'A newsletter', proposal: 'Monthly.' });
  assert.ok((await use('read_metrics', { role: 'Director' })).now);
  assert.deepEqual((await use('list_people', { role: 'Director' })).roles.map((r: any) => r.name), ['Director']);
  assert.deepEqual((await api().decisionLog(await tok(ada), 'org')).workboard.taskPositions.map((p) => p.task.name), ['For everyone']);
});

test('a due date is a day, and is late only once that day is over everywhere', async () => {
  const at = (iso: string) => due({ dueDate: '2026-12-24T00:00:00.000Z', isCompleted: false }, Date.parse(iso));
  assert.deepEqual(at('2026-12-25T05:50:00Z'), { dueDate: '2026-12-24', overdue: false }); // still the 24th in the Americas
  assert.equal(at('2026-12-25T12:00:00Z').overdue, true);
  assert.deepEqual(due({ dueDate: null, isCompleted: false }), { dueDate: null, overdue: false });
  assert.equal(due({ dueDate: '2020-01-01', isCompleted: true }).overdue, false);
});

test('its program tells what AI it used: the sponsor sees it and hears once that it had to stop', async () => {
  const use = { month: '2026-12', spentCents: 120, limitCents: 1000, runs: 9, state: 'ok' as const };
  const seen = async (d: Dev) => (await api().agent(await tok(d), botId)).agent.use;
  assert.equal(await seen(grace), null);
  await bot.agent.reportUse(inst.url, use);
  assert.deepEqual(await seen(grace), use);
  const other = await deviceWithVta('Olu');
  await other.client.useLink((await api().createInvite(await tok(ada), { maxUses: 1 })).joinUrl, 'Olu');
  assert.equal(await seen(other), null);
  for (const spentCents of [1000, 1001]) await bot.agent.reportUse(inst.url, { ...use, spentCents, state: 'resting' });
  assert.equal((await told(grace, /no AI allowance left/)).length, 1);
  await assert.rejects(bot.agent.reportUse(inst.url, { ...use, spentCents: -1 }), /whole number/);
  await assert.rejects(bot.agent.reportUse(inst.url, { ...use, month: 'soon' }), /month/);
});
