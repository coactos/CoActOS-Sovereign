/** Leaving the organization and being removed: access ends at once, nothing held is left behind or left stuck, and the record keeps the name. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { AgentClient, InstanceClient, WORKBOARD_TEMPLATES } from '@coactos/client-core';
import { deviceWithVta } from '../scripts/device-sim.ts';
import { startInstance, type RunningInstance } from './helpers.ts';

type Dev = Awaited<ReturnType<typeof deviceWithVta>>;
let inst: RunningInstance;
let ada: Dev, grace: Dev, alan: Dev, eve: Dev;
let graceToken: string;
const api = () => new InstanceClient(inst.url);
const tok = (d: Dev) => d.client.accessToken(inst.url);
const db = () => inst.env.db;
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const fails = (status: number, words?: RegExp) => (e: unknown) => {
  const x = e as { status?: number; message: string };
  assert.equal(x.status, status, x.message);
  if (words) assert.match(x.message, words);
  return true;
};
const departures = () => (inst.app as unknown as { departures: { tick(): Promise<boolean> } }).departures;
const invite = async (d: Dev = ada) => (await api().createInvite(await tok(d), { maxUses: 5 })).joinUrl;
const uuidOf = async (d: Dev) => (await db().query('SELECT identity_uuid FROM app.members WHERE did = $1', [d.did])).rows[0].identity_uuid as string;
const group = async (d: Dev, name: string, ...others: Dev[]) => {
  const { id } = (await api().createCircle(await tok(d), { name, kind: 'team' })).circle;
  for (const o of others) await api().addCircleMember(await tok(d), id, o.did);
  return id;
};
async function agentOf(d: Dev, name: string) {
  const v = await deviceWithVta(name);
  const agent = new AgentClient(v.vta);
  await agent.connect((await api().createAgentLink(await tok(d))).link, name, 'Helps');
  const found = (await api().agents(await tok(d))).agents.find((a) => a.did === v.did)!;
  await d.client.signRequest(inst.url, found.toSign!);
  return { did: v.did, id: found.id, agent };
}

before(async () => {
  inst = await startInstance('leaving.example.com');
  [ada, grace, alan, eve] = [await deviceWithVta('Ada'), await deviceWithVta('Grace'), await deviceWithVta('Alan'), await deviceWithVta('Eve')];
  await ada.client.useLink(await inst.setupLink('Leavers Co-op'), 'Ada');
  const url = await invite();
  for (const [d, n] of [[grace, 'Grace'], [alan, 'Alan'], [eve, 'Eve']] as const) await d.client.useLink(url, n);
  const all = { actor_is_verified_member: true } as const;
  for (const a of ['group.create', 'agent.sponsor', 'org.invite'] as const) await api().setRule(await tok(ada), null, a, all);
});
after(async () => { await inst.close(); });

test('only those the rule names may remove, and an admin cannot be removed, nor the last one leave', async () => {
  await assert.rejects(api().removeMember(await tok(grace), alan.did), fails(403));
  await assert.rejects(api().departure(await tok(grace), alan.did), fails(403));
  await assert.rejects(api().leaveOrganization(await tok(ada)), fails(409, /admin/));
  await assert.rejects(api().removeMember(await tok(ada), ada.did), fails(409));
  await api().setRule(await tok(ada), null, 'org.remove', { actor_is_verified_member: true });
  await assert.rejects(api().removeMember(await tok(grace), ada.did), fails(409, /stop being one/));
  await api().setRule(await tok(ada), null, 'org.remove', { actor_is_org_admin: true });
});

test('removing someone ends all they hold, and nothing waits for them any longer', async () => {
  const [a, g, l] = [await tok(ada), await tok(grace), await tok(alan)];
  graceToken = g;
  const shared = await group(grace, 'Kitchen', alan, eve);
  const alone = await group(grace, 'Diary');
  const own = await agentOf(grace, 'Scribe');
  const hired = await agentOf(grace, 'Bookkeeper');
  await api().addCircleMember(g, shared, own.did);
  const columns = (await db().query("SELECT name, type, \"notnull\" AS need, dflt_value FROM pragma_table_info('agent_hosting')")).rows;
  const need = columns.filter((c) => c.need && c.dflt_value === null && !['id', 'identity_uuid', 'asked_by'].includes(c.name)).map((c) => c.name as string);
  await db().query(
    `INSERT INTO app.agent_hosting (id, identity_uuid, asked_by${need.map((n) => `, ${n}`).join('')}) VALUES ('h1', $1, $2${need.map(() => ", 'x'").join('')})`,
    [hired.id, await uuidOf(grace)]);

  // Work, a role, chats, a vote, two decisions and an agreement that all wait for her.
  await api().createWorkboard(g, shared, { name: 'B', columns: WORKBOARD_TEMPLATES[0].columns });
  const { task } = await api().createTask(g, shared, { name: 'Wash up', assignees: [grace.did, alan.did] });
  const role = (await api().createRole(a, { name: 'Treasurer' })).role;
  const offer = (await api().offerRole(a, role.id, grace.did)).offer;
  await ada.client.signRequest(inst.url, offer.ceremonyId);
  await grace.client.signRequest(inst.url, offer.ceremonyId);
  const dm = (await api().startConversation(l, { kind: 'direct', did: grace.did })).id;
  const trio = (await api().startConversation(l, { kind: 'adhoc', title: 'Trio', dids: [grace.did, eve.did] })).id;
  const epoch = (await api().chatConversation(l, trio)).epoch;
  const vote = (await api().createVote(l, { circleId: shared, title: 'Soup?', voteType: 'yes_no' })).vote.id;
  await api().castVote(l, vote, 'yes');
  await api().castVote(await tok(eve), vote, 'yes');
  const hers = (await api().createDecision(g, { circleId: shared, title: 'Hers', proposal: 'New pans.', decisionType: 'consent' })).decision.id;
  await api().decisionAction(g, hers, 'start');
  const his = (await api().createDecision(l, { circleId: shared, title: 'His', proposal: 'New knives.', decisionType: 'consent' })).decision.id;
  await api().decisionAction(l, his, 'start', { askNow: true });
  await api().raiseObjection(g, his, 'We have knives.');
  const pact = (await api().createAgreement(g, { circleId: shared, kind: 'working_agreement', title: 'Pact', content: 'Be kind.' })).agreement.id;
  await api().agreementAction(g, pact, 'publish');
  for (const d of [alan, eve]) await d.client.signAgreement(inst.url, pact);
  const herInvite = await invite(grace);

  const p = await api().departure(a, grace.did);
  assert.deepEqual([p.endsAgents, p.orphansAgents, p.roles], [['Scribe'], ['Bookkeeper'], 1]);
  assert.equal(p.closes.length + p.closesHidden, 1);
  assert.deepEqual((await api().departure(g, grace.did)).closes, ['Diary'], 'she sees which');

  assert.deepEqual(await api().removeMember(a, grace.did), { left: true, complete: true });

  await assert.rejects(api().me(graceToken), fails(403, /no longer a member/), 'a session she already had');
  grace.client.forgetTokens?.();
  await assert.rejects(new InstanceClient(inst.url).members(graceToken), fails(403));
  await assert.rejects((await deviceWithVta('New')).client.useLink(herInvite, 'New'), 'her invitations are void');

  assert.ok(!(await api().members(a)).members.some((m) => m.did === grace.did));
  await assert.rejects(api().member(a, grace.did), fails(404));
  assert.equal((await api().people(a)).people.find((x) => x.did === grace.did)?.displayName, 'Grace', 'the record keeps her name');

  const c = await api().circle(await tok(alan), shared);
  assert.deepEqual(c.members.map((m) => m.displayName).sort(), ['Alan', 'Eve']);
  assert.equal(c.members.find((m) => m.displayName === 'Alan')!.isAdmin, true, 'the group is not left without an admin');
  assert.ok((await db().query('SELECT archived_at FROM app.circles WHERE id = $1', [alone])).rows[0].archived_at);

  assert.equal((await api().agent(a, own.id)).agent.state, 'ended');
  assert.equal((await api().agent(a, hired.id)).agent.state, 'unsponsored');
  assert.ok((await api().notifications(a)).notifications.some((n) => /Bookkeeper needs a new sponsor/.test(n.title)));
  await assert.rejects(own.agent.accessToken(inst.url));

  assert.equal((await api().role(a, role.id)).role.name, 'Treasurer');
  assert.equal((await db().query("SELECT count(*)::int AS n FROM app.role_assignments WHERE identity_uuid = $1 AND status = 'accepted'", [await uuidOf(grace)])).rows[0].n, 0);
  assert.deepEqual((await db().query("SELECT m.display_name FROM app.task_assignees t JOIN app.members m USING (identity_uuid) WHERE t.task_id = $1 AND t.status = 'active'", [task.id])).rows.map((r) => r.display_name), ['Alan']);

  assert.deepEqual((await api().chatConversation(l, trio)).members.map((m) => m.displayName), ['Alan', 'Eve']);
  assert.ok((await api().chatConversation(l, trio)).epoch > epoch, 'new keys are made without her');
  assert.equal((await api().conversations(l)).conversations.find((x) => x.id === dm)?.title, 'Grace', 'he still sees who it was with');
  await assert.rejects(api().startConversation(l, { kind: 'direct', did: grace.did }));

  assert.equal((await api().vote(l, vote)).vote.status, 'passed', 'the vote had everyone else');
  const run = await api().decision(l, hers);
  assert.equal(run.you.isRunner, true);
  assert.equal(run.you.isProposer, true);
  assert.equal(run.decision.proposedBy.displayName, 'Grace');
  const d2 = await api().decision(l, his);
  assert.ok(!d2.participants.some((x) => x.displayName === 'Grace'));
  assert.equal(d2.objections[0].status, 'withdrawn');
  assert.equal((await api().agreement(l, pact)).versions[0].status, 'active', 'everyone left has signed');

  for (const who of [() => api().addCircleMember(l, shared, grace.did), () => api().offerRole(a, role.id, grace.did), () => api().createTask(l, shared, { name: 'x', assignees: [grace.did] })]) await assert.rejects(who());
  const creds = (await db().query("SELECT left_done_at FROM app.members WHERE did = $1", [grace.did])).rows[0];
  assert.ok(creds.left_done_at);
});

test('someone who was removed comes back only by a new invitation, as a newcomer', async () => {
  await db().query("UPDATE app.members SET left_at = now() - interval '1 minute' WHERE did = $1", [grace.did]);
  const old = await invite();
  await db().query("UPDATE app.invites SET created_at = now() - interval '1 hour' WHERE revoked_at IS NULL AND created_by = $1", [await uuidOf(ada)]);
  await assert.rejects(grace.client.useLink(old, 'Grace'), fails(403, /new invitation/));
  await db().query('INSERT INTO app.join_tickets (id, mode, token_hash, expires_at) VALUES ($1, $2, $3, $4)', ['t1', 'join', sha('open'), new Date(Date.now() + 3600_000)]);
  await api().setOrgLanding(await tok(ada), { joinButton: 'join' });
  await assert.rejects(grace.client.join(inst.url, 'open', 'Grace'), fails(403, /new invitation/));
  await grace.client.useLink(await invite(), 'Grace H');
  const me = await api().me(await tok(grace));
  assert.equal(me.displayName, 'Grace H');
  assert.equal(me.isOrgAdmin, false);
  assert.ok(!(await api().circles(await tok(grace))).circles.some((c) => ['Kitchen', 'Diary'].includes(c.name) && c.youAreMember));
  assert.equal((await api().myCredentials(await tok(grace))).credentials.filter((c) => !(c as { revoked?: boolean }).revoked).length, 1);
});

test('anyone may leave; what is interrupted is finished later, and before they return', async () => {
  const mine = await group(eve, 'Reading', alan);
  await db().query("CREATE TRIGGER stuck BEFORE UPDATE ON task_assignees BEGIN SELECT RAISE(ABORT, 'stuck'); END");
  const { task } = await (async () => {
    await api().createWorkboard(await tok(eve), mine, { name: 'B', columns: WORKBOARD_TEMPLATES[0].columns });
    return api().createTask(await tok(eve), mine, { name: 'Read', assignees: [eve.did] });
  })();
  assert.deepEqual(await api().leaveOrganization(await tok(eve)), { left: true, complete: false });
  assert.ok((await api().notifications(await tok(ada))).notifications.some((n) => n.title === 'Eve left the organization'));
  assert.ok(!(await api().circle(await tok(alan), mine)).members.some((m) => m.did === eve.did), 'the rest ended all the same');
  await assert.rejects(eve.client.useLink(await invite(), 'Eve'), fails(409, /not been closed/));
  await db().query('DROP TRIGGER stuck');
  assert.equal(await departures().tick(), true);
  assert.equal((await db().query('SELECT status FROM app.task_assignees WHERE task_id = $1', [task.id])).rows[0].status, 'inactive');
  await db().query('INSERT INTO app.join_tickets (id, mode, token_hash, expires_at) VALUES ($1, $2, $3, $4)', ['t2', 'join', sha('open2'), new Date(Date.now() + 3600_000)]);
  await eve.client.join(inst.url, 'open2', 'Eve');
  assert.equal((await api().me(await tok(eve))).displayName, 'Eve', 'who left by themself may come back as anyone may');
});
