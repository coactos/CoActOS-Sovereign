/**
 * A Space's content belongs to its members: direct members and organization
 * admins get in; other people in the organization do not, whatever the
 * configurable Rules say. Someone named on one item keeps that item only.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { InstanceClient, WORKBOARD_TEMPLATES } from '@coactos/client-core';
import { deviceWithVta } from '../scripts/device-sim.ts';
import { startInstance, type RunningInstance } from './helpers.ts';

type Dev = Awaited<ReturnType<typeof deviceWithVta>>;
let inst: RunningInstance;
let ada: Dev; // organization admin, not in the Space
let grace: Dev; // the Space's admin
let alan: Dev; // the Space's ordinary member
let oscar: Dev; // in the organization only
let nina: Dev; // in the organization only, but named on single items
const uuid: Record<string, string> = {};

const api = () => new InstanceClient(inst.url);
const tok = (d: Dev) => d.client.accessToken(inst.url);
const inDays = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString();

const NOT_A_MEMBER = 'You are not a member of this group.';
async function refused(what: string, p: Promise<unknown>) {
  await assert.rejects(p, (e: Error & { status?: number }) => {
    assert.deepEqual([e.status, e.message], [403, NOT_A_MEMBER], what);
    return true;
  }, what);
}
async function missing(what: string, p: Promise<unknown>) {
  await assert.rejects(p, (e: Error & { status?: number }) => {
    assert.equal(e.status, 404, `${what}: ${e.message}`);
    return true;
  }, what);
}

let space = '';
let inner = '';
/** Everything in the Space that has its own address. */
const it = {} as Record<
  'asset' | 'role' | 'decision' | 'comment' | 'objection' | 'vote' | 'tension' | 'agreement' | 'meeting' | 'session' | 'agendaItem' | 'budget' | 'expense', string>;
/** The same kinds of thing at organization level. */
const org = {} as Record<'role' | 'decision' | 'vote' | 'agreement', string>;

before(async () => {
  inst = await startInstance('spaces.example.com');
  ada = await deviceWithVta('Ada');
  await ada.client.useLink(await inst.setupLink('Acme Co-op'), 'Ada');
  const { joinUrl } = await api().createInvite(await tok(ada), { maxUses: 10 });
  [grace, alan, oscar, nina] = await Promise.all(['Grace', 'Alan', 'Oscar', 'Nina'].map((n) => deviceWithVta(n)));
  for (const [d, n] of [[grace, 'Grace'], [alan, 'Alan'], [oscar, 'Oscar'], [nina, 'Nina']] as const) await d.client.useLink(joinUrl, n);
  for (const r of (await inst.env.db.query('SELECT identity_uuid, display_name FROM app.members')).rows) uuid[r.display_name] = r.identity_uuid;

  // Ada sets the Space up for Grace, then leaves it: from here on Ada is only an organization admin.
  const a = await tok(ada);
  space = (await api().createCircle(a, { name: 'Kitchen', kind: 'team', description: 'We cook.' })).circle.id;
  await api().addCircleMember(a, space, grace.did, true);
  await api().addCircleMember(a, space, alan.did);
  await api().removeCircleMember(a, space, ada.did);

  const g = await tok(grace);
  inner = (await api().createCircle(g, { name: 'Pastry', kind: 'project', parentId: space })).circle.id;
  await api().createSpaceSkill(g, space, { name: 'Baking' });
  it.asset = (await api().createSpaceAsset(g, space, { name: 'Recipes', contentRef: 'https://example.com/recipes' })).assets[0].id;
  it.role = (await api().createRole(g, { circleId: space, name: 'Head cook' })).role.id;
  it.tension = (await api().raiseTension(g, { circleId: space, title: 'The oven is slow' })).tension.id;
  it.decision = (await api().createDecision(g, { circleId: space, title: 'New oven', proposal: 'Buy one.', decisionType: 'consent' })).decision.id;
  it.comment = (await api().addDecisionComment(g, it.decision, 'A gas one?', { kind: 'suggestion' })).comments[0].id;
  it.objection = 'objection-1';
  const step = (await inst.env.db.query('SELECT id FROM app.decision_steps WHERE decision_id = $1 LIMIT 1', [it.decision])).rows[0].id;
  await inst.env.db.query('INSERT INTO app.decision_objections (id, decision_id, step_id, raised_by, text) VALUES ($1, $2, $3, $4, $5)',
    [it.objection, it.decision, step, uuid.Alan, 'Too dear']);
  it.vote = (await api().createVote(g, { circleId: space, title: 'Gas or electric?', voteType: 'yes_no', anonymous: true })).vote.id;
  it.agreement = (await api().createAgreement(g, { circleId: space, kind: 'other', title: 'Clean as you go', content: 'We clean.' })).agreement.id;
  const meeting = await api().scheduleMeeting(g, { circleId: space, kind: 'tactical', title: 'Kitchen weekly', startsAt: inDays(2), durationMinutes: 30, timezone: 'UTC' });
  it.meeting = meeting.meeting.id;
  it.session = (await api().openMeetingSession(g, it.meeting, String(meeting.upcoming[0].occurrenceStart))).session.id;
  it.agendaItem = (await api().addAgendaItem(g, it.session, { title: 'Oven', kind: 'other' })).agenda[0].id;
  it.budget = (await api().createBudget(g, { circleId: space, name: 'Flour', amountMinor: 1000, period: 'monthly' })).budget.id;
  it.expense = (await api().createTransaction(g, { circleId: space, kind: 'expense', amountMinor: 700, occurredOn: '2026-01-10' })).transaction!.id;

  org.role = (await api().createRole(a, { name: 'Treasurer' })).role.id;
  org.decision = (await api().createDecision(a, { title: 'Org decision', proposal: 'x', decisionType: 'consent' })).decision.id;
  org.vote = (await api().createVote(a, { title: 'Org vote', voteType: 'yes_no' })).vote.id;
  org.agreement = (await api().createAgreement(a, { kind: 'other', title: 'Org norms', content: 'x' })).agreement.id;
  await api().createTransaction(a, { kind: 'expense', amountMinor: 50, occurredOn: '2026-01-11' });

  // The widest Rules there are: they must not open the Space to people outside it.
  const anyone = { actor_is_verified_member: true } as const;
  for (const action of ['group.create', 'group.edit', 'group.members', 'group.admins', 'role.define', 'role.assign', 'decision.start', 'vote.start',
    'tension.raise', 'agreement.manage', 'meeting.schedule', 'ai.assist', 'rules.edit', 'finance.view', 'finance.enter', 'finance.revenue', 'finance.manage'] as const) {
    await api().setRule(g, space, action, anyone); // by the Space's admin: an outside organization admin may not set all of these
  }
  await api().setRule(a, null, 'finance.view', anyone);
});
after(async () => { await inst.close(); });

/** Every read of the Space, as one person. */
const reads = (t: string): Array<[string, () => Promise<unknown>]> => [
  ['modules', () => api().spaceModules(t, space)],
  ['skills', () => api().spaceSkills(t, space)],
  ['assets', () => api().spaceAssets(t, space)],
  ['rules', () => api().governance(t, space)],
  ['roles', () => api().roles(t, { circleId: space })],
  ['role', () => api().role(t, it.role)],
  ['decisions', () => api().decisions(t, { circleId: space })],
  ['decision', () => api().decision(t, it.decision)],
  ['decision assistant', () => api().decisionAssistant(t, it.decision)],
  ['votes', () => api().votes(t, { circleId: space })],
  ['vote', () => api().vote(t, it.vote)],
  ['tensions', () => api().tensions(t, { circleId: space })],
  ['agreements', () => api().agreements(t, { circleId: space })],
  ['agreement', () => api().agreement(t, it.agreement)],
  ['meetings', () => api().meetings(t, { circleId: space })],
  ['metrics', () => api().metrics(t, { circleId: space })],
  ['finances', () => api().finances(t, { circleId: space })],
  ['transactions', () => api().financeTransactions(t, { circleId: space })],
  ['budgets', () => api().financeBudgets(t, { circleId: space })],
];

test('an organization-only member cannot read anything in a Space', async () => {
  const t = await tok(oscar);
  for (const [what, read] of reads(t)) await refused(what, read());
  await refused('decision records', api().decisionRecords(t, it.decision));
  // These never admitted that they exist to people who may not see them.
  await missing('tension', api().tension(t, it.tension));
  await missing('meeting', api().meeting(t, it.meeting));
  await missing('meeting session', api().meetingSession(t, it.session));
});

test('an organization-only member cannot change anything in a Space, even under the widest Rules', async () => {
  const t = await tok(oscar);
  const writes: Array<[string, () => Promise<unknown>]> = [
    ['edit the group', () => api().updateCircle(t, space, { description: 'mine' })],
    ['archive the group', () => api().archiveCircle(t, space)],
    ['add themselves', () => api().addCircleMember(t, space, oscar.did)],
    ['remove a member', () => api().removeCircleMember(t, space, alan.did)],
    ['make an admin', () => api().setCircleAdmin(t, space, alan.did, true)],
    ['create a group inside', () => api().createCircle(t, { name: 'Sneaky', kind: 'team', parentId: space })],
    ['set modules', () => api().setSpaceModules(t, space, [{ module: 'skills', enabled: false }])],
    ['set a rule', () => api().setRule(t, space, 'group.edit', null)],
    ['add a skill', () => api().createSpaceSkill(t, space, { name: 'x' })],
    ['add an asset', () => api().createSpaceAsset(t, space, { name: 'x', contentRef: 'https://x.example' })],
    ['add an asset version', () => api().addSpaceAssetVersion(t, space, it.asset, { contentRef: 'https://x.example' })],
    ['create a role', () => api().createRole(t, { circleId: space, name: 'x' })],
    ['edit a role', () => api().updateRole(t, it.role, { name: 'x' })],
    ['archive a role', () => api().archiveRole(t, it.role)],
    ['offer a role', () => api().offerRole(t, it.role, alan.did)],
    ['express interest', () => api().expressRoleInterest(t, it.role, 'me')],
    ['start a decision', () => api().createDecision(t, { circleId: space, title: 'x', proposal: 'x', decisionType: 'consent' })],
    ['run a decision', () => api().decisionAction(t, it.decision, 'start')],
    ['amend a proposal', () => api().amendProposal(t, it.decision, 'x')],
    ['join a decision', () => api().setDecisionParticipant(t, it.decision, oscar.did)],
    ['take a position', () => api().setPosition(t, it.decision, 'no_objection')],
    ['object', () => api().raiseObjection(t, it.decision, 'x')],
    ['answer an objection', () => api().updateObjection(t, it.objection, 'resolve', 'x')],
    ['comment', () => api().addDecisionComment(t, it.decision, 'x')],
    ['answer a suggestion', () => api().setSuggestionStatus(t, it.comment, 'declined')],
    ['finalize', () => api().finalizeDecision(t, it.decision, 'x')],
    ['ask the assistant', () => api().askDecisionAssistant(t, it.decision, 'proposal')],
    ['draft with the assistant', () => api().startAiConversation(t, 'role', { circleId: space })],
    ['open a vote', () => api().createVote(t, { circleId: space, title: 'x', voteType: 'yes_no' })],
    ['cast a ballot', () => api().castVote(t, it.vote, 'yes')],
    ['close a vote', () => api().closeVote(t, it.vote)],
    ['raise a tension', () => api().raiseTension(t, { circleId: space, title: 'x' })],
    ['draft an agreement', () => api().createAgreement(t, { circleId: space, kind: 'other', title: 'x', content: 'x' })],
    ['edit an agreement', () => api().editAgreementDraft(t, it.agreement, { title: 'x' })],
    ['publish an agreement', () => api().agreementAction(t, it.agreement, 'publish')],
    ['sign an agreement', () => api().requestAgreementSignature(t, it.agreement)],
    ['schedule a meeting', () => api().scheduleMeeting(t, { circleId: space, kind: 'other', title: 'x', startsAt: inDays(1), timezone: 'UTC' })],
    ['record an expense', () => api().createTransaction(t, { circleId: space, kind: 'expense', amountMinor: 1, occurredOn: '2026-01-10' })],
    ['edit an expense', () => api().updateTransaction(t, it.expense, { amountMinor: 1 })],
    ['void an expense', () => api().voidTransaction(t, it.expense)],
    ['create a budget', () => api().createBudget(t, { circleId: space, name: 'x', amountMinor: 1, period: 'monthly' })],
    ['edit a budget', () => api().updateBudget(t, it.budget, { name: 'x' })],
    ['close a budget', () => api().closeBudget(t, it.budget)],
  ];
  for (const [what, write] of writes) await refused(what, write());
  await missing('change a tension', api().updateTension(t, it.tension, { status: 'resolved' }));
  await missing('answer an invitation', api().rsvp(t, it.meeting, 'yes'));
  await missing('add to an agenda', api().addAgendaItem(t, it.session, { title: 'x' }));
  await missing('decide in a meeting', api().decideNow(t, it.agendaItem));
});

test('ids from inside a Space cannot be pulled out through something outside it', async () => {
  const t = await tok(oscar);
  await api().setRule(await tok(ada), null, 'decision.start', { actor_is_verified_member: true });
  await api().setRule(await tok(ada), null, 'meeting.schedule', { actor_is_verified_member: true });
  try {
    await missing('a decision about the Space’s tension', api().createDecision(t, { title: 'x', proposal: 'x', decisionType: 'consent', tensionId: it.tension }));
    const mine = await api().scheduleMeeting(t, { kind: 'other', title: 'Mine', startsAt: inDays(1), durationMinutes: 30, timezone: 'UTC' });
    const s = await api().openMeetingSession(t, mine.meeting.id, String(mine.upcoming[0].occurrenceStart));
    await missing('the Space’s tension on another agenda', api().addAgendaItem(t, s.session.id, { kind: 'tension', tensionId: it.tension }));
    await api().cancelMeeting(t, mine.meeting.id);
  } finally {
    await api().setRule(await tok(ada), null, 'decision.start', null);
    await api().setRule(await tok(ada), null, 'meeting.schedule', null);
  }
});

test('lists without a Space leave out what the person cannot open', async () => {
  const everything = async (d: Dev) => {
    const t = await tok(d);
    const [roles, decisions, votes, tensions, agreements, meetings, tx, budgets, fin] = await Promise.all([
      api().roles(t), api().decisions(t), api().votes(t), api().tensions(t), api().agreements(t), api().meetings(t),
      api().financeTransactions(t), api().financeBudgets(t), api().finances(t),
    ]);
    return {
      roles: roles.roles.map((x) => x.id), decisions: decisions.decisions.map((x) => x.id), votes: votes.votes.map((x) => x.id),
      tensions: tensions.tensions.map((x) => x.id), agreements: agreements.agreements.map((x) => x.id),
      meetings: meetings.occurrences.map((x) => x.meetingId), transactions: tx.transactions.length, budgets: budgets.budgets.length, spent: fin.expenseMinor,
    };
  };
  assert.deepEqual(await everything(oscar), {
    roles: [org.role], decisions: [org.decision], votes: [org.vote], tensions: [], agreements: [org.agreement], meetings: [], transactions: 1, budgets: 0, spent: 50,
  });
  for (const d of [alan, ada]) {
    const seen = await everything(d);
    assert.deepEqual([seen.roles, seen.decisions, seen.votes, seen.agreements].map((x) => x.length), [2, 2, 2, 2]);
    assert.deepEqual([seen.meetings, seen.transactions, seen.budgets, seen.spent], [[it.meeting], 2, 1, 750]);
  }
});

test('members and organization admins read everything in the Space', async () => {
  for (const d of [alan, ada]) for (const [what, read] of reads(await tok(d))) await assert.doesNotReject(read(), what);
  assert.equal((await api().tension(await tok(alan), it.tension)).tension.title, 'The oven is slow');
  assert.equal((await api().meetingSession(await tok(ada), it.session)).session.title, 'Kitchen weekly');
  // Tension visibility is unchanged: an organization admin outside the group does not see its tensions.
  assert.deepEqual((await api().tensions(await tok(ada), { circleId: space })).tensions, []);
  await missing('tension for an outside admin', api().tension(await tok(ada), it.tension));
  // So is anonymity.
  assert.equal((await api().vote(await tok(ada), it.vote)).ballots, null);
});

test('an organization admin outside the Space can edit it, but not its roles', async () => {
  const t = await tok(ada);
  assert.equal((await api().updateCircle(t, space, { description: 'We cook well.' })).circle.description, 'We cook well.');
  assert.ok((await api().createSpaceSkill(t, space, { name: 'Knife work' })).skills.length === 2);
  await assert.rejects(api().createRole(t, { circleId: space, name: 'Porter' }), (e: Error & { status?: number }) => e.status === 403);
});

test('documents and workboards are for the Space’s members only: not even organization admins', async () => {
  const g = await tok(grace);
  const columns = WORKBOARD_TEMPLATES[0].columns;
  const board = ((await api().createWorkboard(g, space, { name: 'Prep', columns })).workboard as { id: string }).id;
  const task = ((await api().createTask(g, space, { name: 'Peel' })).task as { id: string }).id;
  const doc = (await api().createDocument(g, space, { title: 'Allergens', content: 'Nuts.' })).document.id;
  assert.equal((await api().document(await tok(alan), doc, space)).document.title, 'Allergens');

  for (const [who, d] of [['admin', ada], ['outsider', oscar]] as const) {
    const t = await tok(d);
    const acts: Array<[string, () => Promise<unknown>]> = [
      ['boards', () => api().workboards(t, space)],
      ['board', () => api().workboard(t, space, board)],
      ['new board', () => api().createWorkboard(t, space, { name: 'x', columns })],
      ['change board', () => api().updateWorkboard(t, space, board, { name: 'x' })],
      ['delete board', () => api().deleteWorkboard(t, space, board)],
      ['tasks', () => api().tasks(t, space)],
      ['task', () => api().task(t, space, task)],
      ['new task', () => api().createTask(t, space, { name: 'x' })],
      ['change task', () => api().updateTask(t, space, task, { name: 'x' })],
      ['archive task', () => api().setTaskArchived(t, space, task, true)],
      ['move task', () => api().moveTaskOnBoard(t, space, board, task, columns[1].id, 0)],
      ['delete task', () => api().deleteTask(t, space, task)],
      ['documents', () => api().documents(t, space)],
      ['new document', () => api().createDocument(t, space, { title: 'x' })],
    ];
    for (const [what, act] of acts) await refused(`${who}: ${what}`, act());
    // By id, through the Space's address and through the personal one.
    for (const via of [space, undefined]) {
      for (const act of [
        () => api().document(t, doc, via), () => api().updateDocument(t, doc, { title: 'x' }, via ?? space),
        () => api().deleteDocument(t, doc, via), () => api().documentEvents(t, doc, via),
      ]) await assert.rejects(act(), (e: Error & { status?: number }) => e.status === 403 || e.status === 404, `${who}: document`);
    }
    assert.ok(!(await api().documents(t)).documents.some((x) => x.id === doc));
  }
  assert.equal((await api().document(g, doc, space)).document.title, 'Allergens', 'unchanged');
  assert.equal(((await api().task(g, space, task)).task as { name: string }).name, 'Peel');
});

test('an unknown group is still 404', async () => {
  const t = await tok(oscar);
  await missing('circle', api().circle(t, 'nope'));
  for (const read of [
    () => api().spaceSkills(t, 'nope'), () => api().spaceAssets(t, 'nope'), () => api().spaceModules(t, 'nope'), () => api().roles(t, { circleId: 'nope' }),
    () => api().decisions(t, { circleId: 'nope' }), () => api().votes(t, { circleId: 'nope' }), () => api().tensions(t, { circleId: 'nope' }),
    () => api().agreements(t, { circleId: 'nope' }), () => api().meetings(t, { circleId: 'nope' }), () => api().metrics(t, { circleId: 'nope' }),
    () => api().finances(t, { circleId: 'nope' }), () => api().governance(t, 'nope'),
  ]) await missing('unknown group', read());
});

test('outsiders see a Space’s basic summary, and nothing about who or what is inside', async () => {
  const d = await api().circle(await tok(oscar), space);
  assert.deepEqual([d.circle.name, d.circle.description, d.circle.kind], ['Kitchen', 'We cook well.', 'team']);
  assert.deepEqual([d.circle.canAccess, d.members, d.children, d.history], [false, [], [], []]);
  assert.ok(Object.values(d.can).every((x) => x === false));
  const names = async (who: Dev) => (await api().circles(await tok(who))).circles.map((c) => c.name).sort();
  assert.deepEqual(await names(oscar), ['Kitchen'], 'the project inside the Space is not listed');
  assert.deepEqual(await names(alan), ['Kitchen', 'Pastry']);
  assert.deepEqual(await names(ada), ['Kitchen', 'Pastry']);
  // Asked for directly, the inner project does not say where it sits.
  assert.equal((await api().circle(await tok(oscar), inner)).circle.parentId, null);

  const member = await api().circle(await tok(alan), space);
  assert.deepEqual([member.circle.canAccess, member.members.length, member.children.length], [true, 2, 1]);
  assert.ok(member.history.length > 0);
  const admin = await api().circle(await tok(ada), space);
  assert.deepEqual([admin.circle.canAccess, admin.circle.youAreMember, admin.members.length], [true, false, 2]);
});

test('membership is direct: being in the Space does not open the groups inside it', async () => {
  await refused('inner skills', api().spaceSkills(await tok(alan), inner));
  await api().addCircleMember(await tok(grace), inner, alan.did);
  assert.deepEqual((await api().spaceSkills(await tok(alan), inner)).skills, []);
});

test('someone named on an item can use that item, and only that item', async () => {
  const g = await tok(grace);
  const n = await tok(nina);

  // A decision they take part in.
  const d = (await api().createDecision(g, { circleId: space, title: 'Ask Nina', proposal: 'x', decisionType: 'consent', participants: [nina.did] })).decision.id;
  assert.equal((await api().decision(n, d)).you.isParticipant, true);
  assert.equal((await api().addDecisionComment(n, d, 'Hello')).comments.length, 1);
  assert.deepEqual((await api().decisions(n)).decisions.map((x) => x.id).sort(), [d, org.decision].sort());
  await refused('another decision', api().decision(n, it.decision));

  // A vote they are a voter in.
  await inst.env.db.query('INSERT INTO app.vote_voters (vote_id, identity_uuid) VALUES ($1, $2)', [it.vote, uuid.Nina]);
  assert.equal((await api().castVote(n, it.vote, 'yes')).you.response, 'yes');
  assert.ok((await api().votes(n)).votes.some((x) => x.id === it.vote));

  // An agreement they are asked to sign.
  const a = (await api().createAgreement(g, { circleId: space, kind: 'other', title: 'With Nina', content: 'x', signerScope: 'people', people: [nina.did] })).agreement.id;
  await api().agreementAction(g, a, 'publish');
  assert.equal((await api().agreement(n, a)).you.needToSign, true);
  assert.deepEqual((await api().agreementsToSign(n)).agreements.map((x) => x.id), [a]);
  assert.ok((await api().requestAgreementSignature(n, a)).ceremonyId);
  await refused('another agreement', api().agreement(n, it.agreement));

  // A meeting they are invited to.
  await api().setMeetingParticipants(g, it.meeting, { add: [nina.did] });
  assert.equal((await api().meeting(n, it.meeting)).meeting.title, 'Kitchen weekly');
  assert.equal((await api().rsvp(n, it.meeting, 'yes')).you.rsvp, 'yes');

  // A role they are offered.
  await inst.env.db.query("INSERT INTO app.role_assignments (id, role_id, identity_uuid, status, offered_by, note) VALUES ('offer-1', $1, $2, 'offered', $3, '')", [it.role, uuid.Nina, uuid.Grace]);
  assert.equal((await api().role(n, it.role)).role.name, 'Head cook');
  assert.deepEqual((await api().roles(n)).roles.map((x) => x.id).sort(), [it.role, org.role].sort());
  assert.equal((await api().respondToRoleOffer(n, 'offer-1', false)).assignments[0].status, 'declined');
  await refused('the role after declining it', api().role(n, it.role));

  // None of that opens the Space itself.
  for (const [what, read] of reads(n)) if (what !== 'vote') await refused(what, read());
  assert.equal((await api().circle(n, space)).circle.canAccess, false);
});

test('a formal Space’s community policy is for its members, and is changed only by its own rules', async () => {
  const a = await tok(ada);
  const { circle } = await api().createCircle(a, { name: 'Council', kind: 'team' });
  const did = (await ada.client.formalizeGroup(inst.url, circle.id)).circle.vtcDid!;
  const outsider = await api().circle(await tok(grace), circle.id);
  assert.deepEqual([outsider.circle.canAccess, outsider.circle.vtcDid, outsider.members], [false, did, []]);
  await refused('read the policy', api().communityPolicy(await tok(grace), did));
  assert.equal((await api().communityPolicy(a, did)).did, did);

  // Grace may change the Kitchen's rules. Naming the Kitchen does not reach another community, or the organization.
  const binding = { ruleType: 'task:p2pts:rule:revoke-membership:0.1', enabled: false, circleId: space };
  await refused('change another Space’s policy', api().setPolicyBinding(await tok(grace), { did, ...binding }));
  const vtn = (await inst.env.db.query('SELECT vtn_did FROM app.instance WHERE id = 1')).rows[0].vtn_did;
  await assert.rejects(api().setPolicyBinding(await tok(grace), { did: vtn, ...binding }), (e: Error & { status?: number }) => e.status === 403);
  assert.equal((await api().setPolicyBinding(a, { did, ...binding })).bindings.length > 0, true);
});

test('losing membership closes the Space', async () => {
  const other = (await api().createCircle(await tok(ada), { name: 'Garden', kind: 'team' })).circle.id;
  await api().addCircleMember(await tok(ada), other, oscar.did);
  assert.deepEqual((await api().spaceAssets(await tok(oscar), other)).assets, []);
  await api().removeCircleMember(await tok(oscar), other, oscar.did); // leaving on one's own always works
  await refused('assets after leaving', api().spaceAssets(await tok(oscar), other));
});

test('by default, organization-level actions are for organization admins', async () => {
  await api().setRule(await tok(ada), null, 'finance.view', null);
  const t = await tok(oscar);
  const can = (await api().me(t)).can;
  for (const a of ['decision.start', 'vote.start', 'tension.raise', 'meeting.schedule', 'finance.view', 'group.create'] as const) assert.equal(can[a], false, a);
  for (const attempt of [
    () => api().createCircle(t, { name: 'x', kind: 'team' }), () => api().createVote(t, { title: 'x', voteType: 'yes_no' }), () => api().finances(t),
  ]) await assert.rejects(attempt(), (e: Error & { status?: number }) => e.status === 403 && /organization admins/.test(e.message));
  // Changing the Rules opens them again.
  await api().setRule(await tok(ada), null, 'tension.raise', { actor_is_verified_member: true });
  assert.ok((await api().raiseTension(t, { title: 'Too many meetings' })).tension.id);
});
