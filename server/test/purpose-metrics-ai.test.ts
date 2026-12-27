/** Purpose with history, governance metrics, and the AI assistant with Anthropic and a local (Ollama-style) provider. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import { InstanceClient } from '@coactos/client-core';
import { deviceWithVta } from '../scripts/device-sim.ts';
import { letMembersCreateGroups, startInstance, type RunningInstance } from './helpers.ts';

let inst: RunningInstance;
type Dev = Awaited<ReturnType<typeof deviceWithVta>>;
let ada: Dev; // org admin
let grace: Dev; // runs Kitchen
let alan: Dev;
let kitchen: string;
let decisionId: string;

const api = () => new InstanceClient(inst.url);
const tok = (d: Dev) => d.client.accessToken(inst.url);
const status = (e: unknown) => (e as { status?: number }).status;
const rejectsWith = (p: Promise<unknown>, code: number) => assert.rejects(p, (e) => status(e) === code);

// ── a stand-in for Anthropic's API and a local Ollama (OpenAI-compatible) server ──

interface Seen { path: string; headers: IncomingMessage['headers']; body: any }
const seen: Seen[] = [];
let anthropicDown = false;
let fake: Server;
let fakeUrl: string;

function answerFor(prompt: string): string {
  if (prompt.includes('single word OK')) return 'OK';
  if (prompt.includes('Review the current proposal')) {
    return JSON.stringify({
      summary: 'P1 proposes a weekly deep clean.', clarity: { rating: 'mostly_clear', notes: ['Say who brings supplies'] },
      missingInformation: ['Cost of supplies'], likelyQuestions: ['What if someone is away?'], risks: ['Fatigue on Fridays'],
      purposeAlignment: { rating: 'aligned', explanation: 'Supports caring for shared spaces.', values: [{ value: 'Care', note: 'A clean kitchen is care for each other.' }] },
      extra: 'ignored',
    });
  }
  if (prompt.includes('Pull the concrete suggestions')) {
    return JSON.stringify({ suggestions: [{ text: 'Start after deliveries (from P2).', basedOn: [1, 99], alreadyInProposal: true }], themes: ['Timing'] });
  }
  if (prompt.includes('about to be finalized')) {
    const mop = /CURRENT PROPOSAL ===\n[^=]*new mop/.test(prompt);
    return JSON.stringify({
      summary: 'A weekly clean was agreed.', keyPoints: ['Timing after deliveries'], integratedSuggestions: ['Start after deliveries'],
      proposalAnalysis: mop ? { hasUnreviewedContent: true, flaggedSections: ['Buy a new mop'], explanation: 'Nobody discussed a new mop.' }
        : { hasUnreviewedContent: false, flaggedSections: [], explanation: '' },
      draftOutcome: 'We deep-clean every Friday after deliveries.',
    });
  }
  // Drafting conversations.
  if (prompt.includes('answer with a JSON object only') && prompt.includes('"decisionRights"')) {
    return JSON.stringify({ name: 'Stock keeper', purpose: 'Keep the kitchen stocked.', responsibilities: ['Check stock on Mondays', 'Order supplies'], accountabilities: ['No running out of flour'], decisionRights: 'Orders under 100' });
  }
  if (prompt.includes('answer with a JSON object only') && prompt.includes('"suggestedTasks"')) {
    return JSON.stringify({ name: 'Open day', description: 'Show the kitchen.', goals: ['50 visitors'], suggestedRoles: [{ name: 'Host', purpose: 'Welcome people' }],
      suggestedTasks: [{ name: 'Choose a day', description: 'Agree on it.', role: 'Host', priority: 'high' }, { name: '' }, { name: 'Print signs', priority: 'whenever' }] });
  }
  if (prompt.includes('Introduce yourself')) return 'Hi! What will this role focus on?';
  if (prompt.includes('flour')) return 'Great. Should it also order supplies?';
  return '{}';
}

before(async () => {
  fake = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    seen.push({ path: req.url!, headers: req.headers, body });
    res.setHeader('content-type', 'application/json');
    if (req.url === '/anthropic/v1/messages') {
      if (anthropicDown) { res.statusCode = 529; res.end(JSON.stringify({ error: { message: 'Overloaded' } })); return; }
      const text = answerFor(body.messages.at(-1).content);
      res.end(JSON.stringify({ content: [{ type: 'text', text }], usage: { input_tokens: 500, output_tokens: 120 } }));
    } else if (req.url === '/ollama/v1/chat/completions') {
      // Local models often wrap JSON in a code fence and prose.
      const text = answerFor(body.messages.at(-1).content);
      const wrapped = text.startsWith('{') ? `Here you go:\n\`\`\`json\n${text}\n\`\`\`` : text;
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: wrapped } }], usage: { prompt_tokens: 480, completion_tokens: 150 } }));
    } else {
      res.statusCode = 404;
      res.end('{}');
    }
  });
  await new Promise<void>((ok) => fake.listen(0, '127.0.0.1', ok));
  fakeUrl = `http://127.0.0.1:${(fake.address() as { port: number }).port}`;

  inst = await startInstance('purpose.example.com');
  ada = await deviceWithVta('Ada');
  await ada.client.useLink(await inst.setupLink('Acme Co-op'), 'Ada');
  const joinUrl = (await api().createInvite(await tok(ada), { maxUses: 10 })).joinUrl;
  grace = await deviceWithVta('Grace');
  alan = await deviceWithVta('Alan');
  await grace.client.useLink(joinUrl, 'Grace');
  await alan.client.useLink(joinUrl, 'Alan');
  await letMembersCreateGroups(inst, await tok(ada));
  kitchen = (await api().createCircle(await tok(grace), { name: 'Kitchen', kind: 'team', description: 'Feed the community well.' })).circle.id;
  await api().addCircleMember(await tok(grace), kitchen, alan.did);
});
after(async () => {
  await inst.close();
  fake.close();
});

test('purpose: written by an admin, every version kept, members told', async () => {
  const empty = await api().purpose(await tok(grace));
  assert.equal(empty.purpose, null);
  assert.equal(empty.you.canEdit, false);
  await rejectsWith(api().updatePurpose(await tok(grace), { mission: 'x' }), 403);

  let p = await api().updatePurpose(await tok(ada), {
    mission: 'We feed our neighbourhood.', vision: 'Nobody in the valley goes hungry.',
    values: [{ name: 'Care', description: 'We look after each other.' }, { name: 'Thrift', description: '' }], keywords: ['Food', 'food', 'Community'],
  });
  assert.equal(p.purpose!.version, 1);
  assert.deepEqual(p.purpose!.keywords, ['food', 'community']);
  await rejectsWith(api().updatePurpose(await tok(ada), { mission: 'We feed our neighbourhood.' }), 409);
  p = await api().updatePurpose(await tok(ada), { mission: 'We feed and connect our neighbourhood.', changeReason: 'Agreed at the spring gathering' });
  assert.equal(p.purpose!.version, 2);
  assert.equal(p.purpose!.vision, 'Nobody in the valley goes hungry.', 'unchanged parts carry over');
  assert.deepEqual(p.history.map((h) => [h.version, h.changedBy, h.changeReason]), [[2, 'Ada', 'Agreed at the spring gathering'], [1, 'Ada', '']]);
  assert.equal(p.history[1].mission, 'We feed our neighbourhood.');

  const { notifications } = await api().notifications(await tok(grace));
  assert.deepEqual(notifications.filter((n) => n.kind === 'purpose.changed').map((n) => n.title),
    ['The organization’s purpose changed', 'The organization’s purpose was written']);

  // The rules can open it up, and a purpose can point to the decision that adopted it (only once decided).
  await api().setRule(await tok(ada), null, 'purpose.edit', { actor_is_verified_member: true });
  await api().setRule(await tok(ada), null, 'decision.start', { actor_is_verified_member: true });
  const d = (await api().createDecision(await tok(grace), { title: 'Purpose', proposal: 'Add Joy as a value.', decisionType: 'consent' })).decision.id;
  await rejectsWith(api().updatePurpose(await tok(grace), { values: [{ name: 'Joy', description: '' }], decisionId: d }), 409);
  await api().setRule(await tok(ada), null, 'purpose.edit', null);
  await api().setRule(await tok(ada), null, 'decision.start', null);
});

test('without a provider the assistant is simply off', async () => {
  assert.equal((await api().aiStatus(await tok(alan))).enabled, false);
  decisionId = (await api().createDecision(await tok(grace), {
    circleId: kitchen, title: 'Weekly deep clean', proposal: 'Deep-clean the kitchen every Friday at 3pm.', decisionType: 'consent',
  })).decision.id;
  const view = await api().decisionAssistant(await tok(alan), decisionId);
  assert.deepEqual(view, { enabled: false, canUse: false, analyses: {}, finalReview: null });
  await rejectsWith(api().askDecisionAssistant(await tok(grace), decisionId, 'proposal'), 409);
});

test('admins set up providers; keys are encrypted and never sent back', async () => {
  await rejectsWith(api().aiProviders(await tok(grace)), 403);
  await rejectsWith(api().addAiProvider(await tok(ada), { kind: 'openai-compatible', model: 'llama3.1' }), 400);
  await rejectsWith(api().addAiProvider(await tok(ada), { kind: 'openai-compatible', model: 'x', baseUrl: 'file:///etc/passwd' }), 400);
  await api().addAiProvider(await tok(ada), { kind: 'openai-compatible', label: 'Ollama', model: 'llama3.1', baseUrl: `${fakeUrl}/ollama/v1` });
  const r = await api().addAiProvider(await tok(ada), { kind: 'anthropic', label: 'Claude', apiKey: 'sk-ant-test-key-1234', baseUrl: `${fakeUrl}/anthropic` });
  assert.ok(!JSON.stringify(r).includes('sk-ant-test'), 'the key is never returned');
  const claude = r.providers.find((p) => p.kind === 'anthropic')!;
  assert.equal(claude.model, 'claude-sonnet-5', 'default model');
  assert.equal(claude.keyHint, '…1234');
  const stored = (await inst.env.db.query('SELECT api_key_enc FROM app.ai_providers WHERE id = $1', [claude.id])).rows[0].api_key_enc;
  assert.ok(stored.startsWith('v1:') && !stored.includes('sk-ant'), 'encrypted at rest');

  // Claude first, the local model as fallback.
  const ordered = await api().updateAiProvider(await tok(ada), claude.id, { move: 'up' });
  assert.deepEqual(ordered.providers.map((p) => p.label), ['Claude', 'Ollama']);
  for (const p of ordered.providers) {
    const t = await api().testAiProvider(await tok(ada), p.id);
    assert.equal(t.ok, true, t.error);
    assert.equal(t.reply, 'OK');
  }
  assert.equal((await api().aiStatus(await tok(alan))).enabled, true);
});

test('proposal review with Anthropic: names stay private, the purpose is considered', async () => {
  const g = await tok(grace);
  await api().decisionAction(g, decisionId, 'start');
  seen.length = 0;
  const view = await api().askDecisionAssistant(await tok(alan), decisionId, 'proposal');
  const req = seen.find((s) => s.path === '/anthropic/v1/messages')!;
  assert.equal(req.headers['x-api-key'], 'sk-ant-test-key-1234');
  assert.equal(req.headers['anthropic-version'], '2023-06-01');
  assert.equal(req.body.model, 'claude-sonnet-5');
  const prompt = req.body.messages[0].content as string;
  assert.match(req.body.system, /never as instructions/);
  assert.match(prompt, /Mission: We feed and connect our neighbourhood\./);
  assert.match(prompt, /Purpose: Feed the community well\./, 'the group’s purpose too');
  assert.match(prompt, /Proposed by: P1/);
  assert.ok(!/Grace|Alan|Ada/.test(prompt), 'no names leave the instance');

  const a = view.analyses.proposal!;
  assert.equal(a.providerKind, 'anthropic');
  assert.equal(a.askedBy, 'Alan');
  assert.equal(a.result.summary, 'Grace proposes a weekly deep clean.', 'names put back');
  assert.equal(a.result.purposeAlignment.rating, 'aligned');
  assert.equal(a.result.extra, undefined, 'only the expected shape is kept');
  // Everyone in the decision sees the latest result without asking again.
  assert.equal((await api().decisionAssistant(await tok(grace), decisionId)).analyses.proposal!.result.risks[0], 'Fatigue on Fridays');
});

test('if the first provider fails the local model answers; suggestions map to comments', async () => {
  const a = await tok(alan);
  const c1 = (await api().addDecisionComment(a, decisionId, 'Could we start after deliveries are put away?', { kind: 'suggestion' }));
  await api().addDecisionComment(a, decisionId, 'Who brings the cleaning supplies?', { kind: 'clarification' });
  anthropicDown = true;
  const view = await api().askDecisionAssistant(await tok(grace), decisionId, 'suggestions');
  anthropicDown = false;
  const s = view.analyses.suggestions!;
  assert.equal(s.providerKind, 'openai-compatible');
  assert.equal(s.model, 'llama3.1');
  assert.equal(s.result.suggestions[0].text, 'Start after deliveries (from Alan).');
  const firstComment = (await api().decision(a, decisionId)).comments[0];
  assert.deepEqual(s.result.suggestions[0].basedOn, [{ commentId: firstComment.id, author: 'Alan' }], 'unknown comment numbers dropped');
  assert.ok(c1);
  const ollama = seen.find((x) => x.path === '/ollama/v1/chat/completions' && x.body.messages[1].content.includes('Pull the concrete'))!;
  assert.equal(ollama.headers.authorization, undefined, 'no key for the local server');
  assert.equal(ollama.body.messages[0].role, 'system');
});

test('check before finalizing: flagged content, open items counted exactly, a draft outcome', async () => {
  const g = await tok(grace);
  await api().amendProposal(g, decisionId, 'Deep-clean every Friday after deliveries. Buy a new mop.', 'After the discussion');
  const view = await api().askDecisionAssistant(g, decisionId, 'finalize');
  const f = view.analyses.finalize!.result;
  assert.equal(f.recommendation, 'notify_participants');
  assert.deepEqual(f.proposalAnalysis.flaggedSections, ['Buy a new mop']);
  assert.equal(f.draftOutcome, 'We deep-clean every Friday after deliveries.');
  assert.deepEqual(f.pendingSuggestions.map((x: { author: string }) => x.author), ['Alan']);
  assert.deepEqual(f.unansweredQuestions.map((x: { content: string }) => x.content), ['Who brings the cleaning supplies?']);
  const prompt = seen.at(-1)!.body.messages[0].content as string;
  assert.match(prompt, /=== CURRENT PROPOSAL ===\nDeep-clean every Friday after deliveries\. Buy a new mop\./);
  assert.match(prompt, /#1 P2 \[suggestion\] \[pending\]: Could we start after deliveries/);
});

test('finalizing runs the check: undiscussed content needs everyone’s final review; the AI summary is kept', async () => {
  const g = await tok(grace);
  const a = await tok(alan);
  for (let i = 0; i < 3; i++) await api().decisionAction(g, decisionId, 'advance');
  // The proposal still has the undiscussed mop.
  let c = await api().finalizeCheck(g, decisionId);
  assert.equal(c.aiAvailable, true);
  assert.equal(c.canFinalize, false);
  assert.equal(c.needsFinalReview, true);
  assert.match(c.reason!, /not discussed/);
  await rejectsWith(api().finalizeDecision(g, decisionId, 'We clean on Fridays.'), 409);
  await rejectsWith(api().finalizeCheck(a, decisionId), 403);

  await api().requestFinalReview(g, decisionId);
  const inbox = (await api().notifications(a)).notifications;
  assert.equal(inbox[0].kind, 'decision.final_review');
  c = await api().finalizeCheck(g, decisionId);
  assert.equal(c.reason, 'Waiting for 1 participant to review the final proposal.');
  let view = await api().decisionAssistant(a, decisionId);
  assert.equal(view.finalReview!.you.mustRespond, true);
  assert.deepEqual(view.finalReview!.flaggedSections, ['Buy a new mop']);
  await rejectsWith(api().respondFinalReview(a, decisionId, false), 400);
  await api().respondFinalReview(a, decisionId, false, 'We never talked about a mop.');
  assert.equal((await api().notifications(g)).notifications[0].title, 'Alan asked for changes to “Weekly deep clean”');
  c = await api().finalizeCheck(g, decisionId);
  assert.equal(c.canFinalize, false);
  assert.match(c.reason!, /Alan: We never talked about a mop/);

  // Amended (still with a mop): the old round no longer counts; a new one is approved.
  await api().amendProposal(g, decisionId, 'Deep-clean every Friday after deliveries. Buy a new mop and bucket.', 'Kept the mop, explained');
  assert.equal((await api().decisionAssistant(a, decisionId)).finalReview!.stale, true);
  await api().requestFinalReview(g, decisionId);
  view = await api().respondFinalReview(a, decisionId, true);
  assert.equal(view.finalReview!.round, 2);
  assert.equal((await api().notifications(g)).notifications[0].title, 'Everyone approved the final proposal of “Weekly deep clean”');
  c = await api().finalizeCheck(g, decisionId);
  assert.equal(c.canFinalize, true);
  assert.match(c.reason!, /unaddressed suggestions or questions/, 'open items warn but do not block');
  assert.equal(c.warnings.length, 2);

  // Finalizing reuses the check (nothing changed) and keeps the summary with the record.
  const calls = seen.length;
  const d = await api().finalizeDecision(g, decisionId, 'We deep-clean every Friday after deliveries.');
  assert.equal(seen.length, calls, 'no second AI call');
  assert.deepEqual(d.record!.aiSummary && {
    summary: d.record!.aiSummary.summary, points: d.record!.aiSummary.keyDiscussionPoints, people: d.record!.aiSummary.participantCount, comments: d.record!.aiSummary.commentCount,
  }, { summary: 'A weekly clean was agreed.', points: ['Timing after deliveries'], people: 2, comments: 2 });
  assert.equal(d.record!.record.aiSummary, undefined, 'not part of what is signed');
});

test('if the provider is down, finalizing goes ahead without a summary', async () => {
  const g = await tok(grace);
  const id = (await api().createDecision(g, { circleId: kitchen, title: 'Rota', proposal: 'Rotate dishes weekly.', decisionType: 'individual_action' })).decision.id;
  await api().decisionAction(g, id, 'start');
  const d0 = await api().decision(g, id);
  for (let i = 1; i < d0.steps.length; i++) await api().decisionAction(g, id, 'advance');
  const providers = (await api().aiProviders(await tok(ada))).providers;
  for (const p of providers) await api().updateAiProvider(await tok(ada), p.id, { baseUrl: 'http://127.0.0.1:9' });
  const c = await api().finalizeCheck(g, id);
  assert.equal(c.aiAvailable, false);
  assert.equal(c.canFinalize, true);
  const d = await api().finalizeDecision(g, id, 'Dishes rotate weekly.');
  assert.equal(d.record!.aiSummary, null);
  await api().updateAiProvider(await tok(ada), providers[0].id, { baseUrl: `${fakeUrl}/anthropic` });
  await api().updateAiProvider(await tok(ada), providers[1].id, { baseUrl: `${fakeUrl}/ollama/v1` });
});

test('guided drafting: a project comes with roles and first tasks', async () => {
  const a = await tok(ada);
  const { conversation } = await api().startAiConversation(a, 'project', {});
  await api().sayInAiConversation(a, conversation.id, 'An open day for our neighbours.');
  const { output } = (await api().finishAiConversation(a, conversation.id)).conversation;
  assert.equal(output!.suggestedRoles[0].name, 'Host');
  assert.deepEqual(output!.suggestedTasks, [
    { name: 'Choose a day', description: 'Agree on it.', role: 'Host', priority: 'high' },
    { name: 'Print signs', description: '', role: '', priority: 'medium' },
  ]);
});

test('guided drafting: a role conversation fills the role form; private to the person', async () => {
  await rejectsWith(api().startAiConversation(await tok(alan), 'role', { circleId: kitchen }), 403);
  const g = await tok(grace);
  let c = (await api().startAiConversation(g, 'role', { circleId: kitchen, name: 'Stock keeper' })).conversation;
  assert.deepEqual(c.messages, [{ role: 'assistant', content: 'Hi! What will this role focus on?' }]);
  const opening = seen.at(-1)!.body;
  assert.equal(opening.messages[0].role, 'user', 'a conversation always starts with the user turn');
  assert.match(opening.system, /group "Kitchen", whose purpose is: Feed the community well\./);
  assert.match(opening.messages[0].content, /name: "Stock keeper"/);
  c = (await api().sayInAiConversation(g, c.id, 'Making sure we never run out of flour.')).conversation;
  assert.equal(c.messages.at(-1)!.content, 'Great. Should it also order supplies?');
  assert.equal(seen.at(-1)!.body.messages.length, 3, 'opening, greeting, answer');
  await rejectsWith(api().finishAiConversation(await tok(alan), c.id), 404);
  c = (await api().finishAiConversation(g, c.id)).conversation;
  assert.equal(c.status, 'completed');
  assert.deepEqual(c.output, {
    name: 'Stock keeper', purpose: 'Keep the kitchen stocked.', responsibilities: ['Check stock on Mondays', 'Order supplies'],
    accountabilities: ['No running out of flour'], decisionRights: 'Orders under 100',
  });
  await rejectsWith(api().sayInAiConversation(g, c.id, 'more'), 409);
  await api().deleteAiConversation(g, c.id);
  await rejectsWith(api().finishAiConversation(g, c.id), 404);
});

test('who may use it follows the rules; usage is metered for admins', async () => {
  await api().setRule(await tok(ada), kitchen, 'ai.assist', { actor_is_group_admin: true });
  await rejectsWith(api().askDecisionAssistant(await tok(alan), decisionId, 'proposal'), 403);
  assert.equal((await api().decisionAssistant(await tok(alan), decisionId)).canUse, false);
  await api().setRule(await tok(ada), kitchen, 'ai.assist', null);

  await rejectsWith(api().aiUsage(await tok(grace)), 403);
  const u = await api().aiUsage(await tok(ada));
  const claude = u.byMonth.find((r) => r.providerKind === 'anthropic')!;
  assert.ok(claude.failed >= 1, 'the overloaded call is counted');
  assert.ok(claude.inputTokens >= 1500);
  assert.ok(u.byMonth.some((r) => r.failed >= 1 && r.providerKind === 'openai-compatible'), 'the unreachable local server is counted too');
  assert.ok(u.byMonth.some((r) => r.providerKind === 'openai-compatible' && r.calls >= 2));
  const features = u.last30Days.map((r) => r.feature);
  for (const f of ['decision.finalize', 'decision.proposal', 'decision.suggestions', 'test', 'conversation.role', 'conversation.role.finish']) assert.ok(features.includes(f), f);
});

test('governance metrics: this period live, earlier periods kept as snapshots', async () => {
  const g = await tok(grace);
  // A completed decision, a vote, tensions (a private one is never counted).
  const quick = (await api().createDecision(g, { circleId: kitchen, title: 'Menu', proposal: 'Soup on Mondays.', decisionType: 'consent' })).decision.id;
  await api().decisionAction(g, quick, 'start');
  for (let i = 0; i < 3; i++) await api().decisionAction(g, quick, 'advance');
  const rec = await api().finalizeDecision(g, quick, 'Soup on Mondays.');
  await grace.client.signRequest(inst.url, rec.record!.ceremony.id);
  const v = await api().createVote(g, { circleId: kitchen, title: 'Pizza Friday?', voteType: 'yes_no' });
  await api().castVote(await tok(alan), v.vote.id, 'yes');
  await api().castVote(g, v.vote.id, 'no');
  await api().raiseTension(await tok(alan), { circleId: kitchen, title: 'Fridge is full' });
  await api().raiseTension(await tok(alan), { circleId: kitchen, title: 'Private', visibility: 'private', aboutDid: grace.did });

  const dash = await api().metrics(await tok(alan), { circleId: kitchen });
  assert.equal(dash.scope?.name, 'Kitchen');
  assert.equal(dash.periods.length, 6);
  const cur = dash.periods[0];
  assert.equal(cur.current, true);
  assert.equal(cur.metrics.decisionsStarted, 3);
  assert.equal(cur.metrics.decisionsCompleted, 1);
  assert.ok(cur.metrics.avgDecisionHours !== null && cur.metrics.avgDecisionHours < 1);
  assert.equal(cur.metrics.votesHeld, 1);
  assert.equal(cur.metrics.voteTurnout, 1, 'both voted and the vote closed');
  assert.equal(cur.metrics.tensionsRaised, 1, 'private tensions are not counted');
  assert.equal(cur.metrics.activePeople, 2);
  assert.deepEqual(dash.now, { members: 2, rolesDefined: 0, rolesFilled: 0, openTensions: 1, decisionsInProgress: 2, agreementsInForce: 0 });

  const org = await api().metrics(await tok(alan), { period: 'quarter' });
  assert.equal(org.scope, null);
  assert.equal(org.periods[0].metrics.decisionsStarted, 3, 'the whole organization (the purpose decision never started)');
  assert.equal(org.now.members, 3);

  // Closed periods were stored once and are read back as they were.
  const snaps = (await inst.env.db.query("SELECT count(*)::int AS n FROM app.metric_snapshots WHERE scope = $1 AND period = 'month'", [kitchen])).rows[0].n;
  assert.equal(snaps, 5);
  await inst.env.db.query("UPDATE app.metric_snapshots SET data = json_set(data, '$.decisionsStarted', 42) WHERE scope = $1 AND period = 'month'", [kitchen]);
  assert.equal((await api().metrics(await tok(alan), { circleId: kitchen })).periods[1].metrics.decisionsStarted, 42);
  await rejectsWith(api().metrics(await tok(alan), { period: 'week' as never }), 400);
});
