/** Decision processes, tensions and quick votes. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { InstanceClient } from '@coactos/client-core';
import { artifactDigest, verifySignatureCredential, verifyVtaLog } from '@coactos/vta-core';
import { deviceWithVta } from '../scripts/device-sim.ts';
import { letMembersCreateGroups, startInstance, type RunningInstance } from './helpers.ts';

let inst: RunningInstance;
type Dev = Awaited<ReturnType<typeof deviceWithVta>>;
let ada: Dev; // org admin
let grace: Dev;
let alan: Dev;
let kitchen: string;

const api = () => new InstanceClient(inst.url);
const tok = (d: Dev) => d.client.accessToken(inst.url);
const status = (e: unknown) => (e as { status?: number }).status;
const rejectsWith = (p: Promise<unknown>, code: number, msg?: RegExp) =>
  assert.rejects(p, (e) => status(e) === code && (!msg || msg.test((e as Error).message)));

before(async () => {
  inst = await startInstance('decide.example.com');
  ada = await deviceWithVta('Ada');
  await ada.client.useLink(await inst.setupLink('Acme Co-op'), 'Ada');
  const inv = await api().createInvite(await tok(ada), { maxUses: 5 });
  grace = await deviceWithVta('Grace');
  alan = await deviceWithVta('Alan');
  await grace.client.useLink(inv.joinUrl, 'Grace');
  await alan.client.useLink(inv.joinUrl, 'Alan');
  await letMembersCreateGroups(inst, await tok(ada));
  kitchen = (await api().createCircle(await tok(grace), { name: 'Kitchen', kind: 'team' })).circle.id;
  await api().addCircleMember(await tok(grace), kitchen, alan.did);
  await api().addCircleMember(await tok(grace), kitchen, ada.did);
});
after(async () => { await inst.close(); });

test('a full consent process ends in a signed, verifiable decision record', async () => {
  const g = await tok(grace);
  const a = await tok(alan);
  let d = await api().createDecision(g, {
    circleId: kitchen, title: 'Weekly deep clean', proposal: 'Deep-clean the kitchen every Friday at 4pm.', decisionType: 'consent',
  });
  const id = d.decision.id;
  assert.equal(d.decision.status, 'draft');
  assert.deepEqual(d.steps.map((s) => s.type), ['proposal', 'discussion', 'objections', 'final_check']);
  assert.deepEqual(d.participants.map((p) => [p.displayName, p.role]).sort(), [['Ada', 'participant'], ['Alan', 'participant'], ['Grace', 'proposer']]);
  await rejectsWith(api().decisionAction(a, id, 'start'), 403, /proposer or facilitator/);

  d = await api().decisionAction(g, id, 'start');
  assert.equal(d.steps[0].status, 'in_progress');
  d = await api().decisionAction(g, id, 'advance');
  assert.equal(d.steps[1].status, 'in_progress');

  // Discussion: a suggestion, integrated by amending the proposal (history kept).
  d = await api().addDecisionComment(a, id, 'Make it 3pm so the evening shift is free', { kind: 'suggestion' });
  const suggestion = d.comments.find((c) => c.kind === 'suggestion')!;
  assert.equal(suggestion.suggestionStatus, 'pending');
  await rejectsWith(api().setSuggestionStatus(a, suggestion.id, 'integrated'), 403);
  await api().setSuggestionStatus(g, suggestion.id, 'integrated');
  d = await api().addDecisionComment(g, id, 'Good idea, done', { parentId: suggestion.id });
  d = await api().amendProposal(g, id, 'Deep-clean the kitchen every Friday at 3pm.', 'Moved to 3pm (Alan)');
  assert.deepEqual(d.proposalVersions.map((v) => v.version), [1, 2]);
  assert.equal(d.decision.proposal, 'Deep-clean the kitchen every Friday at 4pm.', 'the original proposal is kept');
  await rejectsWith(api().setPosition(a, id, 'no_objection'), 409, /objection or consent step on/);

  // Objection round: Alan objects; it must be resolved before moving on.
  d = await api().decisionAction(g, id, 'advance');
  assert.equal(d.steps[2].positions, 'consent');
  d = await api().raiseObjection(a, id, 'Fridays at 3pm clash with deliveries: the floor would be wet while boxes come in.');
  const objection = d.objections[0];
  await rejectsWith(api().setPosition(a, id, 'no_objection'), 409, /Withdraw your open objection/);
  await rejectsWith(api().decisionAction(g, id, 'advance'), 409, /1 objection is still unresolved/);
  await api().updateObjection(g, objection.id, 'resolving');
  await rejectsWith(api().updateObjection(a, objection.id, 'resolve', 'x'), 403);
  d = await api().amendProposal(g, id, 'Deep-clean the kitchen every Friday at 3pm, after deliveries are put away.', 'Integrates Alan’s objection');
  d = await api().updateObjection(g, objection.id, 'resolve', 'Cleaning starts after deliveries are put away.');
  assert.equal(d.objections[0].status, 'resolved');
  d = await api().setPosition(a, id, 'no_objection');
  d = await api().setPosition(await tok(ada), id, 'no_objection');

  // Last step: finalize, then the attester (the proposer here, no facilitator) signs on the phone.
  d = await api().decisionAction(g, id, 'advance');
  assert.equal(d.you.canFinalize, true);
  await rejectsWith(api().decisionAction(g, id, 'advance'), 409, /last step/);
  d = await api().finalizeDecision(g, id, 'Deep clean on Fridays', 'typo: too short');
  const first = d.record!.ceremony.id;
  d = await api().withdrawDecisionRecord(g, id); // taken back before signing, to correct it
  assert.equal(d.decision.status, 'active');
  assert.equal((await api().ceremony(g, first)).status, 'cancelled');
  d = await api().finalizeDecision(g, id, 'We deep-clean every Friday from 3pm, once deliveries are away.', 'Safe to try for a month.');
  assert.equal(d.decision.status, 'finalizing');
  const ceremony = d.record!.ceremony;
  assert.deepEqual(ceremony.waitingFor, { did: grace.did, displayName: 'Grace', intent: 'attest-outcome' });
  assert.equal((await api().signatureRequests(g)).requests[0].artifactType, 'decision-record');

  const signed = await grace.client.signRequest(inst.url, ceremony.id);
  assert.equal(signed.status, 'complete');
  d = await api().decision(a, id);
  assert.equal(d.decision.status, 'completed');
  assert.equal(d.steps[3].status, 'complete');

  // The record: what was decided, who took part, how the objection was resolved.
  const rec = d.record!.record;
  assert.equal(rec.proposal, 'Deep-clean the kitchen every Friday at 3pm, after deliveries are put away.');
  assert.equal(rec.attestedBy.did, grace.did);
  assert.deepEqual(rec.objections, [{ by: alan.did, status: 'resolved', resolution: 'Cleaning starts after deliveries are put away.' }]);

  // Anyone can verify the signature from the signer's log alone, and re-check the unsigned inputs.
  const vc = signed.signers[0].vc!;
  const v = verifySignatureCredential(vc, {
    log: verifyVtaLog(grace.did, (await api().didLog(a, grace.did)).rotationLog).log,
    expect: { signedDigest: artifactDigest(rec), intent: 'attest-outcome', artifactType: 'decision-record' },
  });
  assert.equal(v.signerDid, grace.did);
  const inputs = await api().decisionRecords(a, id);
  assert.equal(inputs.unchanged, true);
  assert.equal(artifactDigest(inputs.records), rec.recordsDigest);
  assert.equal(inputs.records.positions.find((p: { did: string }) => p.did === ada.did).position, 'no_objection');

  // Tampering with a recorded position afterwards is detectable.
  await inst.env.db.query("UPDATE app.decision_participants SET position = NULL WHERE decision_id = $1", [id]);
  assert.equal((await api().decisionRecords(a, id)).unchanged, false);
  await rejectsWith(api().addDecisionComment(a, id, 'late'), 409, /closed/);
});

test('consensus needs everyone to agree or stand aside; a block stops it', async () => {
  const g = await tok(grace);
  let d = await api().createDecision(g, {
    circleId: kitchen, title: 'New fridge', proposal: 'Buy a larger fridge.', decisionType: 'consensus', facilitator: ada.did,
  });
  const id = d.decision.id;
  assert.equal(d.participants.find((p) => p.did === ada.did)?.role, 'facilitator');
  const f = await tok(ada);
  await api().decisionAction(f, id, 'start'); // the facilitator runs it
  await api().decisionAction(f, id, 'advance');
  d = await api().decisionAction(f, id, 'advance');
  assert.equal(d.steps[2].positions, 'consensus');
  await api().setPosition(g, id, 'agree');
  await api().setPosition(await tok(alan), id, 'block');
  await rejectsWith(api().setPosition(g, id, 'no_objection'), 400);
  d = await api().decisionAction(f, id, 'advance');
  assert.deepEqual(d.you.finalizeBlockers, ['Someone is blocking.', '1 participant has not stated a position.']);
  await rejectsWith(api().finalizeDecision(f, id, 'x'), 409, /blocking/);

  // Amending clears positions; everyone restates.
  d = await api().amendProposal(g, id, 'Buy a larger, energy-efficient fridge.');
  assert.ok(d.participants.every((p) => p.position === null));
  await api().setPosition(g, id, 'agree');
  await api().setPosition(await tok(alan), id, 'stand_aside');
  d = await api().setPosition(f, id, 'agree');
  assert.equal(d.you.canFinalize, true);
  d = await api().finalizeDecision(f, id, 'We buy an energy-efficient fridge.');
  assert.equal(d.record!.ceremony.waitingFor?.did, ada.did, 'the facilitator attests a group decision');
  await ada.client.signRequest(inst.url, d.record!.ceremony.id);
  assert.equal((await api().decision(g, id)).decision.status, 'completed');
});

test('an advice process: the decider gathers advice, decides and signs', async () => {
  const a = await tok(alan);
  let d = await api().createDecision(a, {
    circleId: kitchen, title: 'Knife supplier', proposal: 'Switch to the local knife supplier.', decisionType: 'advice', mode: 'realtime',
  });
  const id = d.decision.id;
  assert.equal(d.decision.mode, 'realtime');
  assert.deepEqual(d.steps.map((s) => s.type), ['proposal', 'seek_advice', 'decision']);
  await api().decisionAction(a, id, 'start');
  await api().decisionAction(a, id, 'advance');
  d = await api().addDecisionComment(await tok(grace), id, 'Their sharpening service is good', { kind: 'advice' });
  await api().decisionAction(a, id, 'advance');
  d = await api().finalizeDecision(a, id, 'We switch to the local supplier.', 'Advice was positive.');
  await alan.client.signRequest(inst.url, d.record!.ceremony.id);
  assert.equal((await api().decision(a, id)).decision.status, 'completed');
});

test('pause, reopen and cancel', async () => {
  const g = await tok(grace);
  const id = (await api().createDecision(g, { circleId: kitchen, title: 'Menu', proposal: 'Rotate the menu monthly.', decisionType: 'consent' })).decision.id;
  let d = await api().decisionAction(g, id, 'start');
  d = await api().decisionAction(g, id, 'advance');
  d = await api().decisionAction(g, id, 'pause');
  await rejectsWith(api().addDecisionComment(await tok(alan), id, 'hi').then(() => api().decisionAction(g, id, 'advance')), 409, /paused/);
  d = await api().decisionAction(g, id, 'resume');
  d = await api().decisionAction(g, id, 'advance', { skip: false });
  d = await api().reopenDecisionStep(g, id, d.steps[1].id, 'We need more discussion');
  assert.deepEqual(d.steps.map((s) => s.status), ['complete', 'in_progress', 'pending', 'pending']);
  assert.equal(d.steps[1].reopenReason, 'We need more discussion');
  d = await api().decisionAction(g, id, 'cancel');
  assert.equal(d.decision.status, 'cancelled');
});

test('only participants take part; group rules decide who may start decisions', async () => {
  const other = (await api().createCircle(await tok(ada), { name: 'Finance', kind: 'team' })).circle.id;
  const id = (await api().createDecision(await tok(ada), { circleId: other, title: 'Budget', proposal: 'Adopt the budget.', decisionType: 'consent' })).decision.id;
  await api().decisionAction(await tok(ada), id, 'start');
  await rejectsWith(api().decision(await tok(alan), id), 403, /not a member of this group/);
  await api().addCircleMember(await tok(ada), other, alan.did);
  await api().addCircleMember(await tok(ada), other, grace.did);
  await rejectsWith(api().addDecisionComment(await tok(alan), id, 'I joined after it started'), 403, /participants/);
  assert.equal((await api().decision(await tok(alan), id)).decision.title, 'Budget', 'but every member of the group can read it');

  await api().setRule(await tok(ada), other, 'decision.start', { actor_is_group_admin: true });
  await rejectsWith(api().createDecision(await tok(grace), { circleId: other, title: 'x', proposal: 'y', decisionType: 'advice' }), 403, /start a decision/i);
});

test('a tension becomes a proposal and resolves when the decision completes; private tensions stay private', async () => {
  const a = await tok(alan);
  const { tension } = await api().raiseTension(a, { circleId: kitchen, title: 'Dishwasher keeps breaking', description: 'Replace the dishwasher.', kind: 'resource' });
  assert.ok((await api().tensions(await tok(grace), { circleId: kitchen })).tensions.some((t) => t.id === tension.id));
  let d = await api().tensionToProposal(a, tension.id, { decisionType: 'individual_action' });
  assert.equal(d.decision.tensionId, tension.id);
  assert.equal((await api().tension(a, tension.id)).tension.status, 'processing');
  await api().decisionAction(a, d.decision.id, 'start');
  await api().decisionAction(a, d.decision.id, 'advance');
  await api().decisionAction(a, d.decision.id, 'advance');
  d = await api().finalizeDecision(a, d.decision.id, 'Replace the dishwasher (within my budget role).');
  await alan.client.signRequest(inst.url, d.record!.ceremony.id);
  assert.equal((await api().tension(a, tension.id)).tension.status, 'resolved');

  const priv = (await api().raiseTension(a, { circleId: kitchen, title: 'Feedback for Grace', kind: 'accountability', visibility: 'private', aboutDid: grace.did })).tension;
  assert.equal((await api().tension(await tok(grace), priv.id)).tension.title, 'Feedback for Grace');
  await rejectsWith(api().tension(await tok(ada), priv.id), 404);
  assert.ok(!(await api().tensions(await tok(ada), { circleId: kitchen })).tensions.some((t) => t.id === priv.id));
});

test('quick votes: yes/no closes when everyone has voted; ranked choice uses instant runoff', async () => {
  let v = await api().createVote(await tok(grace), { circleId: kitchen, title: 'Pizza Friday?', voteType: 'yes_no' });
  const id = v.vote.id;
  assert.equal(v.voters.length, 3);
  await rejectsWith(api().castVote(await tok(grace), id, 'maybe'), 400);
  await api().castVote(await tok(grace), id, 'yes');
  await api().castVote(await tok(alan), id, 'no');
  v = await api().castVote(await tok(alan), id, 'yes'); // change of mind before it closes
  assert.equal(v.results, null, 'results hidden while open');
  v = await api().castVote(await tok(ada), id, 'abstain');
  assert.equal(v.vote.status, 'passed');
  assert.deepEqual(v.results?.counts, { yes: 2, no: 0 });
  assert.equal(v.results?.abstained, 1);
  assert.equal(v.ballots?.length, 3);
  await rejectsWith(api().castVote(await tok(ada), id, 'yes'), 409, /closed/);

  v = await api().createVote(await tok(grace), { circleId: kitchen, title: 'Next dish', voteType: 'ranked_choice', options: ['Soup', 'Curry', 'Stew'], anonymous: true });
  const [soup, curry, stew] = v.vote.options.map((o) => o.id);
  await api().castVote(await tok(grace), v.vote.id, [soup, curry, stew]);
  await api().castVote(await tok(alan), v.vote.id, [curry, soup, stew]);
  v = await api().castVote(await tok(ada), v.vote.id, [stew, curry, soup]);
  assert.equal(v.vote.status, 'completed');
  assert.equal(v.results?.winner, curry, 'Stew is eliminated first, its ballot moves to Curry');
  assert.equal(v.ballots, null, 'anonymous: no ballots shown');

  // Org-wide vote, closed by its deadline.
  v = await api().createVote(await tok(ada), { title: 'Retreat in June?', voteType: 'multiple_choice', options: ['Yes, June', 'July instead'], deadline: new Date(Date.now() + 60_000).toISOString() });
  assert.equal(v.voters.length, 3);
  await api().castVote(await tok(alan), v.vote.id, v.vote.options[1].id);
  await inst.env.db.query("UPDATE app.votes SET deadline = now() - interval '1 second' WHERE id = $1", [v.vote.id]);
  v = await api().vote(await tok(grace), v.vote.id);
  assert.equal(v.vote.status, 'completed');
  assert.equal(v.results?.winner, v.vote.options[1].id);
  await rejectsWith(api().closeVote(await tok(alan), v.vote.id), 403);
});
