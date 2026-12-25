/** AI agents as members: joining with a sponsor, holding a role, being paused and ended, and never being counted or asked as a person. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { AgentClient, InstanceClient, decodeLog, encodeLog } from '@coactos/client-core';
import { agentCode, verifySponsorCredential, type SponsorStatement } from '@coactos/vta-core';
import { deviceWithVta } from '../scripts/device-sim.ts';
import { startInstance, type RunningInstance } from './helpers.ts';

let inst: RunningInstance;
type Dev = Awaited<ReturnType<typeof deviceWithVta>>;
type Bot = Dev & { agent: AgentClient };
let ada: Dev; // org admin
let grace: Dev; // member, sponsors agents once the rule lets members
let alan: Dev; // member
let team: string;

const DAY = 86_400_000;
const api = () => new InstanceClient(inst.url);
const tok = (d: Dev) => d.client.accessToken(inst.url);
const fails = (status: number, words?: RegExp) => (e: unknown) => {
  const x = e as { status?: number; message: string };
  assert.equal(x.status, status, x.message);
  if (words) assert.match(x.message, words);
  return true;
};
const agentsService = () => (inst.app as unknown as { agents: { tick(now?: Date): Promise<void> } }).agents;

async function newBot(name: string): Promise<Bot> {
  const d = await deviceWithVta(name);
  return { ...d, agent: new AgentClient(d.vta) };
}
/** The agent asks to join with this person's link. */
async function ask(sponsor: Dev, name: string, bot?: Bot) {
  const b = bot ?? await newBot(name);
  const { link } = await api().createAgentLink(await tok(sponsor));
  const out = await b.agent.connect(link, name, 'Writes the weekly summary');
  const found = (await api().agents(await tok(sponsor))).agents.find((a) => a.did === b.did)!;
  return { bot: b, out, id: found.id, toSign: found.toSign! };
}
async function admitted(sponsor: Dev, name: string) {
  const a = await ask(sponsor, name);
  await sponsor.client.signRequest(inst.url, a.toSign);
  return a;
}
const view = async (d: Dev, id: string) => (await api().agent(await tok(d), id)).agent;

before(async () => {
  inst = await startInstance('agents.example.com');
  [ada, grace, alan] = [await deviceWithVta('Ada'), await deviceWithVta('Grace'), await deviceWithVta('Alan')];
  await ada.client.useLink(await inst.setupLink('Agents Co-op'), 'Ada');
  const inv = await api().createInvite(await tok(ada), { maxUses: 5 });
  await grace.client.useLink(inv.joinUrl, 'Grace');
  await alan.client.useLink(inv.joinUrl, 'Alan');
  team = (await api().createCircle(await tok(ada), { name: 'Studio', kind: 'team' })).circle.id;
  await api().updateCircle(await tok(ada), team, { autoAdmitMembers: true } as never);
  for (const d of [grace, alan]) await api().addCircleMember(await tok(ada), team, d.did);
});
after(async () => { await inst.close(); });

test('who may bring an agent follows the rule: admins, until the organization says otherwise', async () => {
  await assert.rejects(api().createAgentLink(await tok(grace)), fails(403));
  assert.equal((await api().agents(await tok(grace))).canAdd, false);
  await api().setRule(await tok(ada), null, 'agent.sponsor', { actor_is_verified_member: true });
  assert.equal((await api().agents(await tok(grace))).canAdd, true);
});

test('an agent joins only once its sponsor has signed, and is marked as an AI agent', async () => {
  const { bot, out, id, toSign } = await ask(grace, 'Scribe');
  assert.equal(out.sponsor, 'Grace');
  assert.equal(out.code, agentCode(bot.did));
  assert.equal((await view(grace, id)).code, out.code, 'both sides show the same code');
  assert.equal((await view(grace, id)).state, 'waiting');
  await assert.rejects(view(alan, id), fails(404));
  await assert.rejects(bot.agent.accessToken(inst.url), fails(403, /not signed/));
  assert.ok(!(await api().members(await tok(ada))).members.some((m) => m.did === bot.did));
  assert.ok((await api().notifications(await tok(grace))).notifications.some((n) => n.kind === 'agent.to_sponsor' && n.link === `sign/${toSign}`));
  await assert.rejects(alan.client.signRequest(inst.url, toSign), fails(403));

  const done = await grace.client.signRequest(inst.url, toSign);
  const st = done.artifact as unknown as SponsorStatement;
  assert.equal(st.agent.did, bot.did);
  assert.equal(st.sponsor.did, grace.did);
  assert.ok(!('role' in st));
  const { rotationLog } = await api().didLog(await tok(ada), grace.did);
  const check = (statement: SponsorStatement, now?: number) => verifySponsorCredential(done.signers[0].vc, { statement, sponsorLog: decodeLog(rotationLog), now });
  check(st);
  assert.throws(() => check({ ...st, validUntil: new Date(Date.now() + 900 * DAY).toISOString() }), 'a longer time was not signed');
  assert.throws(() => check(st, Date.parse(st.validUntil) / 1000 + 1), /ended/);

  const m = (await api().members(await tok(alan))).members.find((x) => x.did === bot.did)!;
  assert.equal(m.agent!.state, 'active');
  assert.equal(m.agent!.sponsor!.displayName, 'Grace');
  assert.equal((await api().people(await tok(alan))).people.find((p) => p.did === bot.did)!.agent, true);
  const { credentials } = await api().agentCredentials(await bot.agent.accessToken(inst.url));
  assert.equal(credentials.length, 1);
  assert.match(JSON.stringify(credentials[0].vc), /"subjectKind":"ai_agent"/);
  const human = await api().myCredentials(await tok(alan));
  assert.doesNotMatch(JSON.stringify(human.credentials[0].vc), /subjectKind/);
  assert.ok(!(await api().circle(await tok(ada), team)).members.some((x) => x.did === bot.did), 'not added to groups that take in new members');
});

test('an agent’s sign-in opens nothing but the agent door, and a person’s does not open that', async () => {
  const { bot } = await admitted(ada, 'Doorman');
  const token = await bot.agent.accessToken(inst.url);
  assert.equal((await api().agentMe(token)).sponsor, 'Ada');
  for (const path of ['me', 'org/members', 'org/people', 'org/agents', 'decisions', 'chat/directory', 'notifications', 'roles', 'me/signature-requests']) {
    const r = await fetch(`${inst.url}/api/v1/${path}`, { headers: { authorization: `Bearer ${token}` } });
    assert.equal(r.status, 401, path);
  }
  await assert.rejects(api().agentMe(await tok(ada)), fails(401));
  await assert.rejects(bot.client.accessToken(inst.url), fails(401), 'no ordinary sign-in');
  await assert.rejects(bot.client.useLink((await api().createInvite(await tok(ada), { maxUses: 1 })).joinUrl, 'Person'), fails(409));
  const link = (await api().createAgentLink(await tok(ada))).link;
  await assert.rejects(new AgentClient(alan.vta).connect(link, 'Alan'), fails(409, /belongs to a person/));
});

test('a link works once, for its maker only, and needs the agent’s own signature', async () => {
  const { link } = await api().createAgentLink(await tok(ada));
  const token = new URL(link.replace('coactos://', 'https://x/')).searchParams.get('token')!;
  const bot = await newBot('Forger');
  const { nonce } = await api().challenge(bot.did);
  const bundle = await bot.vta.provisionContext('coactos');
  const body = { token, name: 'Forger', about: '', did: bot.did, rotationLog: encodeLog(await bot.vta.rotationLog()), delegation: bundle.delegation, nonce, signature: Buffer.alloc(64).toString('base64') };
  await assert.rejects(api().agentConnect(body), (e) => (e as { status: number }).status >= 400);
  await bot.agent.connect(link, 'Forger');
  await assert.rejects((await newBot('Second')).agent.connect(link, 'Second'), fails(404));
});

test('an agent holds a role: offered by a person, accepted with its own key, and nothing else is its to sign', async () => {
  const { bot, id } = await admitted(ada, 'Planner');
  await api().addCircleMember(await tok(ada), team, bot.did);
  await assert.rejects(api().addCircleMember(await tok(ada), team, bot.did, true), fails(409));
  await assert.rejects(api().setCircleAdmin(await tok(ada), team, bot.did, true), fails(409, /cannot be an admin/));
  const { role } = await api().createRole(await tok(ada), { circleId: team, name: 'Coordinator', purpose: 'Keeps the plan' });
  const { offer } = await api().offerRole(await tok(ada), role.id, bot.did);
  await assert.rejects(bot.agent.acceptRole(inst.url, offer.ceremonyId), fails(409), 'not before the offer is signed');
  await ada.client.signRequest(inst.url, offer.ceremonyId);
  const mine = (await bot.agent.me(inst.url)).roles;
  assert.deepEqual(mine.map((r) => [r.name, r.status]), [['Coordinator', 'offered']]);
  const after = await bot.agent.acceptRole(inst.url, mine[0].ceremonyId!);
  assert.equal(after.roles[0].status, 'accepted');
  assert.equal((await api().role(await tok(ada), role.id)).role.holders[0].agent, true);
  assert.deepEqual((await view(alan, id)).roles.map((r) => r.name), ['Coordinator']);

  // The record of what it did names who answered for it.
  await new Promise((ok) => setTimeout(ok, 50));
  const { entries } = await api().auditLog(await tok(ada), { did: bot.did });
  assert.ok(entries.some((e) => e.route.endsWith('/agent/signatures/:id/sign') && e.sponsor === 'Ada'));
  assert.ok((await api().auditLog(await tok(ada), { did: ada.did })).entries.every((e) => !e.sponsor));

  // A sponsorship or anyone else's request is refused at the agent door.
  const other = await ask(ada, 'Other');
  await assert.rejects(api().agentSigningRequest(await bot.agent.accessToken(inst.url), other.toSign), fails(403));
});

test('agents are not counted, asked to vote, take part in decisions, sign agreements, meet or chat', async () => {
  const members = (await api().members(await tok(ada))).members;
  const bot = members.find((m) => m.displayName === 'Planner')!;
  const people = members.filter((m) => !m.agent).length;
  assert.equal(people, 3);
  const circle = await api().circle(await tok(ada), team);
  assert.ok(circle.members.some((m) => m.did === bot.did && m.agent));
  assert.equal(circle.circle.memberCount, 3);
  assert.equal((await api().circles(await tok(ada))).circles.find((c) => c.id === team)!.memberCount, 3);
  const db = inst.env.db;
  const { computeUsageDigest } = await import('../src/control/control-plane.ts');
  assert.equal((await computeUsageDigest(db)).memberCount, 3);

  const a = await tok(ada);
  assert.equal((await api().metrics(a)).now.members, 3);
  assert.equal((await api().metrics(a, { circleId: team })).now.members, 3);
  const rows = async (table: string, column: string, id: string) =>
    (await db.query(`SELECT count(*)::int AS n FROM app.${table} WHERE ${column} = $1 AND identity_uuid = $2`, [id, bot.agent!.id])).rows[0].n
    + 10 * (await db.query(`SELECT count(*)::int AS n FROM app.${table} WHERE ${column} = $1`, [id])).rows[0].n;
  for (const circleId of [team, null]) {
    await api().createVote(a, { title: 'Paint', circleId, voteType: 'yes_no' });
    const vote = (await db.query('SELECT id FROM app.votes ORDER BY created_at DESC, rowid DESC LIMIT 1')).rows[0].id;
    assert.equal(await rows('vote_voters', 'vote_id', vote), 30, `three voters, no agent (${circleId})`);
  }
  const d = await api().createDecision(a, { circleId: team, title: 'Plan', proposal: 'Adopt the plan.', decisionType: 'consent' });
  assert.equal(await rows('decision_participants', 'decision_id', d.decision.id), 30);
  await assert.rejects(api().createDecision(a, { circleId: team, title: 'x', proposal: 'y', decisionType: 'consent', facilitator: bot.did }), fails(409, /AI agents/));
  const g = await api().createAgreement(a, { circleId: team, kind: 'working_agreement', title: 'How we work', content: 'Kindly.' });
  await api().agreementAction(a, g.agreement.id, 'publish');
  assert.equal((await db.query('SELECT ratifiers FROM app.agreement_versions WHERE agreement_id = $1', [g.agreement.id])).rows[0].ratifiers.length, 3);
  await assert.rejects(api().createAgreement(a, { kind: 'charter', title: 'x', content: 'y', signerScope: 'people', people: [bot.did] }), fails(404));
  await assert.rejects(api().startConversation(a, { kind: 'direct', did: bot.did }), fails(404));
  await assert.rejects(api().createConnection(await tok(ada), bot.did), fails(404));
});

test('the sponsor pauses it at once; an admin’s pause is not the sponsor’s to lift', async () => {
  const { bot, id } = await admitted(grace, 'Runner');
  await bot.agent.me(inst.url);
  await assert.rejects(api().changeAgent(await tok(alan), id, 'pause'), fails(403));
  assert.equal((await api().changeAgent(await tok(grace), id, 'pause', 'Odd answers')).agent.state, 'paused');
  await assert.rejects(bot.agent.me(inst.url), fails(403, /paused/), 'the token it already had stops working');
  await assert.rejects(api().changeAgent(await tok(ada), id, 'resume'), fails(403), 'the sponsor’s own pause is theirs to lift');
  await api().changeAgent(await tok(grace), id, 'resume');
  await bot.agent.me(inst.url);

  await api().changeAgent(await tok(grace), id, 'pause');
  const v = (await api().changeAgent(await tok(ada), id, 'pause', 'Checking')).agent;
  assert.deepEqual([v.paused!.by, v.paused!.as], ['Ada', 'admin']);
  await assert.rejects(api().changeAgent(await tok(grace), id, 'resume'), fails(403, /admin has to/));
  assert.ok((await api().notifications(await tok(grace))).notifications.some((n) => n.kind === 'agent.changed' && /Ada paused Runner/.test(n.title)));
  assert.equal((await api().changeAgent(await tok(ada), id, 'resume')).agent.state, 'active');
});

test('without a sponsor it stops, until another member signs', async () => {
  const { bot, id } = await admitted(grace, 'Courier');
  await assert.rejects(api().sponsorAgent(await tok(alan), id), fails(409, /Grace answers/));
  // Renewing: signing again replaces the credential, and the old one is revoked.
  const again = await api().sponsorAgent(await tok(grace), id);
  assert.equal((await view(grace, id)).state, 'active', 'still works while the new one waits');
  await grace.client.signRequest(inst.url, again.ceremonyId);
  await bot.agent.me(inst.url);
  const states = (await inst.env.db.query('SELECT status FROM app.agent_sponsorships WHERE identity_uuid = $1 ORDER BY created_at, rowid', [id])).rows.map((r) => r.status);
  assert.deepEqual(states, ['closed', 'active']);

  assert.equal((await api().changeAgent(await tok(grace), id, 'step-back')).agent.state, 'unsponsored');
  await assert.rejects(bot.agent.me(inst.url), fails(403, /answers for/));
  await alan.client.signRequest(inst.url, (await api().sponsorAgent(await tok(alan), id)).ceremonyId);
  assert.equal((await bot.agent.me(inst.url)).sponsor, 'Alan');

  // It ends by itself, with a word before and after.
  await agentsService().tick(new Date(Date.now() + 85 * DAY));
  await agentsService().tick(new Date(Date.now() + 85 * DAY));
  const about = async (re: RegExp) => (await api().notifications(await tok(alan))).notifications.filter((n) => re.test(n.title)).length;
  assert.equal(await about(/You answer for Courier until/), 1);
  await inst.env.db.query("UPDATE app.agent_sponsorships SET valid_until = $2 WHERE identity_uuid = $1 AND status = 'active'", [id, new Date(Date.now() - 1000)]);
  await assert.rejects(bot.agent.me(inst.url), fails(403, /answers for/));
  await agentsService().tick();
  assert.equal(await about(/Courier is paused/), 1);
});

test('one person answers for at most three agents', async () => {
  const mine = async () => (await api().agents(await tok(alan))).agents.filter((a) => a.sponsor?.displayName === 'Alan' && a.state !== 'ended').length;
  while (await mine() < 3) await admitted(alan, `Helper ${await mine()}`);
  await assert.rejects(api().createAgentLink(await tok(alan)), fails(409, /at most 3/));
});

test('ending an agent ends its roles, groups and credentials, and it can join again as itself', async () => {
  const planner = (await api().agents(await tok(ada))).agents.find((a) => a.name === 'Planner')!;
  await assert.rejects(api().changeAgent(await tok(alan), planner.id, 'end'), fails(403));
  assert.equal((await api().changeAgent(await tok(ada), planner.id, 'end')).agent.state, 'ended');
  assert.ok(!(await api().members(await tok(ada))).members.some((m) => m.did === planner.did));
  const circle = await api().circle(await tok(ada), team);
  assert.ok(!circle.members.some((m) => m.did === planner.did));
  const role = (await api().roles(await tok(ada))).roles.find((r) => r.name === 'Coordinator')!;
  assert.deepEqual(role.holders, []);
  await assert.rejects(api().offerRole(await tok(ada), role.id, planner.did), fails(409));
  await assert.rejects(api().addCircleMember(await tok(ada), team, planner.did), fails(409, /no longer a member/));
  const { isRevoked } = await import('../src/trust/membership-credentials.ts');
  const vmcs = await inst.env.trust.ds.all<{ uuid: string }>("SELECT uuid FROM credentials WHERE subject_identity_uuid = ? AND vc_type = 'vmc'", planner.id);
  assert.ok(vmcs.length && (await Promise.all(vmcs.map((c) => isRevoked(inst.env.trust.ds, c.uuid)))).every(Boolean));

  const { bot, id } = await admitted(ada, 'Returner');
  await api().changeAgent(await tok(ada), id, 'end');
  await assert.rejects(bot.agent.me(inst.url), fails(403, /no longer/));
  const back = await ask(ada, 'Returner', bot);
  assert.equal(back.id, id);
  await ada.client.signRequest(inst.url, back.toSign);
  assert.equal((await bot.agent.me(inst.url)).name, 'Returner');
});
