/**
 * The AI assistant against real models (skipped unless configured):
 *   COACTOS_LIVE_OLLAMA=http://127.0.0.1:11434/v1 COACTOS_LIVE_OLLAMA_MODEL=qwen2.5:7b
 *   COACTOS_LIVE_ANTHROPIC_KEY=sk-ant-…   (optional COACTOS_LIVE_ANTHROPIC_MODEL)
 * Local models are slow: allow several minutes.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { InstanceClient } from '@coactos/client-core';
import { deviceWithVta } from '../scripts/device-sim.ts';
import { letMembersCreateGroups, startInstance, type RunningInstance } from './helpers.ts';

const providers = [
  process.env.COACTOS_LIVE_OLLAMA && { label: 'Ollama', kind: 'openai-compatible' as const, baseUrl: process.env.COACTOS_LIVE_OLLAMA, model: process.env.COACTOS_LIVE_OLLAMA_MODEL ?? 'qwen2.5:7b' },
  process.env.COACTOS_LIVE_ANTHROPIC_KEY && { label: 'Claude', kind: 'anthropic' as const, apiKey: process.env.COACTOS_LIVE_ANTHROPIC_KEY, model: process.env.COACTOS_LIVE_ANTHROPIC_MODEL },
].filter(Boolean) as Array<{ label: string; kind: 'openai-compatible' | 'anthropic'; baseUrl?: string; apiKey?: string; model?: string }>;

let inst: RunningInstance;
type Dev = Awaited<ReturnType<typeof deviceWithVta>>;
let ada: Dev;
let grace: Dev;
let alan: Dev;
let kitchen: string;
const api = () => new InstanceClient(inst.url);
const tok = (d: Dev) => d.client.accessToken(inst.url);

before(async () => {
  if (!providers.length) return;
  inst = await startInstance('live.example.com');
  ada = await deviceWithVta('Ada');
  await ada.client.useLink(await inst.setupLink('Valley Food Co-op'), 'Ada');
  const joinUrl = (await api().createInvite(await tok(ada), { maxUses: 10 })).joinUrl;
  grace = await deviceWithVta('Grace');
  alan = await deviceWithVta('Alan');
  await grace.client.useLink(joinUrl, 'Grace');
  await alan.client.useLink(joinUrl, 'Alan');
  await letMembersCreateGroups(inst, await tok(ada));
  await api().updatePurpose(await tok(ada), { mission: 'We make sure nobody in the valley goes hungry.', values: [{ name: 'Care', description: 'We look after each other.' }] });
  kitchen = (await api().createCircle(await tok(grace), { name: 'Kitchen', kind: 'team', description: 'Cook and share meals for the community.' })).circle.id;
  await api().addCircleMember(await tok(grace), kitchen, alan.did);
});
after(async () => { if (inst) await inst.close(); });

for (const p of providers) {
  test(`${p.label} (${p.model ?? 'default model'}): decision review, finalize with summary, and a drafting conversation`, { timeout: 15 * 60_000 }, async () => {
    const a = await tok(ada);
    for (const x of (await api().aiProviders(a)).providers) await api().removeAiProvider(a, x.id);
    const { providers: [prov] } = await api().addAiProvider(a, { kind: p.kind, baseUrl: p.baseUrl, apiKey: p.apiKey, model: p.model, label: p.label });
    const t = await api().testAiProvider(a, prov.id);
    assert.equal(t.ok, true, t.error);
    console.log(`  test: ${t.reply} in ${t.ms} ms`);

    const g = await tok(grace);
    const al = await tok(alan);
    const id = (await api().createDecision(g, {
      circleId: kitchen, title: 'Free Friday soup', decisionType: 'consent',
      proposal: 'Every Friday from 12 to 2, the kitchen serves free soup to anyone who comes, using surplus vegetables from the market.',
    })).decision.id;
    await api().decisionAction(g, id, 'start');
    await api().addDecisionComment(al, id, 'Who collects the surplus vegetables on Friday morning?', { kind: 'clarification' });
    await api().addDecisionComment(al, id, 'We could ask the market to set aside a crate for us on Thursdays.', { kind: 'suggestion' });

    let t0 = Date.now();
    const review = (await api().askDecisionAssistant(al, id, 'proposal')).analyses.proposal!;
    console.log(`  proposal review (${Date.now() - t0} ms):`, JSON.stringify(review.result).slice(0, 600));
    assert.ok(review.result.summary.length > 10);
    assert.ok(review.result.purposeAlignment, 'purpose considered');
    assert.ok(!JSON.stringify(review.result).includes('P1') && !JSON.stringify(review.result).includes('P2'), 'names restored');

    // Amend with something nobody discussed, move to the last step and finalize.
    await api().amendProposal(g, id, 'Every Friday from 12 to 2, the kitchen serves free soup to anyone who comes, using surplus vegetables from the market. We also buy a second large stove for 2,000 euros.', 'Added a stove');
    for (let i = 0; i < 3; i++) await api().decisionAction(g, id, 'advance');
    t0 = Date.now();
    const c = await api().finalizeCheck(g, id);
    console.log(`  finalize check (${Date.now() - t0} ms): canFinalize=${c.canFinalize} needsFinalReview=${c.needsFinalReview} reason=${c.reason}`);
    console.log('  analysis:', JSON.stringify(c.analysis?.result).slice(0, 800));
    assert.equal(c.aiAvailable, true, c.aiError ?? '');
    assert.ok(c.analysis!.result.summary.length > 10);
    if (c.needsFinalReview) {
      await api().requestFinalReview(g, id);
      await api().respondFinalReview(al, id, true);
      const again = await api().finalizeCheck(g, id);
      assert.equal(again.canFinalize, true, again.reason ?? '');
    }
    const d = await api().finalizeDecision(g, id, 'Free soup every Friday 12–2 from market surplus; a second stove is bought.');
    console.log('  saved summary:', JSON.stringify(d.record!.aiSummary).slice(0, 600));
    assert.ok(d.record!.aiSummary!.summary.length > 10);
    assert.equal(d.record!.aiSummary!.commentCount, 2);

    // A role drafted in conversation.
    t0 = Date.now();
    let conv = (await api().startAiConversation(g, 'role', { circleId: kitchen, name: 'Market runner' })).conversation;
    console.log(`  greeting (${Date.now() - t0} ms): ${conv.messages[0].content.slice(0, 300)}`);
    conv = (await api().sayInAiConversation(g, conv.id, 'Collecting surplus vegetables from the market every Friday morning and bringing them to the kitchen by 10.')).conversation;
    console.log(`  reply: ${conv.messages.at(-1)!.content.slice(0, 300)}`);
    conv = (await api().finishAiConversation(g, conv.id)).conversation;
    console.log('  role draft:', JSON.stringify(conv.output));
    assert.ok(conv.output!.name);
    assert.ok(conv.output!.responsibilities.length >= 1);
  });
}

test('live AI providers configured', { skip: providers.length ? false : 'set COACTOS_LIVE_OLLAMA or COACTOS_LIVE_ANTHROPIC_KEY to run' }, () => {});
