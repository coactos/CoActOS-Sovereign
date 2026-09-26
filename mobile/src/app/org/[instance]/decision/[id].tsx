/**
 * One decision: the proposal, its steps, positions and objections, the
 * discussion, and (once decided) the signed record. Live sessions refresh
 * every few seconds.
 */
import { useCallback, useEffect, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { POSITIONS, POSITION_WORDS, TEMPLATE_BY_TYPE, artifactDigestHint, type DecisionDetail, type Position } from '../../../../decision-client';
import { useOrg } from '../../../../org-context';
import { useLoad } from '../../../../use-load';
import { IS_WEB, orgParam } from '../../../../session';
import { COMMENT_KINDS, DECISION_STATUS } from '../../../../decision-words';
import { Badge, Body, Button, Card, ErrorText, Field, Screen, SectionTitle, Segmented, useTheme } from '../../../../ui';
import { AssistantCard } from '../../../../assistant-card';
import { useAiEnabled } from '../../../../ai-drafts';
import type { FinalizeCheck } from '@coactos/client-core';

type Comment = DecisionDetail['comments'][number];

export default function Decision() {
  const t = useTheme();
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id: string }>();
  const { me } = useOrg();
  const { data, error, act, reload, session } = useLoad((s, tok) => s.api.decision(tok, id), [id]);
  const base = session ? `/org/${orgParam(session.instance)}` : '';
  const [draft, setDraft] = useState<string | null>(null);
  const onDraft = useCallback((text: string | null) => setDraft(text), []);

  // Live sessions: keep everyone's screen current.
  const live = data?.decision.mode === 'realtime' && (data.decision.status === 'active' || data.decision.status === 'finalizing');
  useEffect(() => {
    if (!live) return;
    const timer = setInterval(() => void reload(), 4000);
    return () => clearInterval(timer);
  }, [live, reload]);

  if (!data) return <Screen title="Decision" onBack={() => router.back()}><ErrorText error={error} /></Screen>;
  const { decision: d, steps, participants, objections, comments, you } = data;
  const template = TEMPLATE_BY_TYPE[d.decisionType];
  const current = steps.find((s) => s.id === data.currentStepId) ?? null;
  const isLast = current !== null && current.position === steps.length - 1;
  const running = d.status === 'active';
  const positionsOpen = running && steps.some((s) => s.positions && (s.status === 'in_progress' || s.status === 'complete'));
  const positionKind = steps.find((s) => s.positions)?.positions ?? null;
  const open = objections.filter((o) => o.status === 'raised' || o.status === 'resolving');

  return (
    <Screen title={d.title} onBack={() => router.back()}>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', marginBottom: 8 }}>
        <Badge label={template.name} />
        <Badge label={DECISION_STATUS[d.status]} tone={d.status === 'completed' ? 'ok' : d.status === 'active' ? 'accent' : 'muted'} />
        {d.mode === 'realtime' ? <Badge label="Live session" tone="accent" /> : null}
        {d.circleName ? <Badge label={d.circleName} /> : null}
      </View>
      <Text style={{ color: t.muted, fontSize: 13, marginBottom: 8 }}>
        Proposed by {d.proposedBy.displayName}{d.facilitator ? ` · facilitated by ${d.facilitator.displayName}` : ''}
      </Text>
      <ErrorText error={error} />

      <Proposal data={data} act={act} />

      <AssistantCard decisionId={id} status={d.status} hasComments={comments.length > 0} onDraft={onDraft} />

      {data.record ? <Record data={data} base={base} onSign={(cid) => router.push(`${base}/sign/${cid}` as never)}
        onWithdraw={() => void act((s, tok) => s.api.withdrawDecisionRecord(tok, id))} /> : null}

      <SectionTitle>Steps</SectionTitle>
      {steps.map((s) => (
        <StepRow key={s.id} step={s} current={s.id === data.currentStepId} canReopen={you.isRunner && running && current !== null && s.position < current.position}
          onReopen={(reason) => void act((api, tok) => api.api.reopenDecisionStep(tok, id, s.id, reason))} />
      ))}

      {you.isRunner && ['draft', 'active', 'paused'].includes(d.status) ? <RunnerControls data={data} isLast={isLast} act={act} suggestedOutcome={draft} /> : null}

      {positionsOpen && you.isParticipant && positionKind ? (
        <Card>
          <Text style={{ color: t.fg, fontWeight: '600', marginBottom: 4 }}>Your position</Text>
          <Text style={{ color: t.muted, fontSize: 13 }}>
            {you.position ? `You said: ${POSITION_WORDS[you.position]}.` : positionKind === 'consent' ? 'Silence counts as consent, but saying so helps.' : 'Everyone states a position.'}
          </Text>
          <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
            {POSITIONS[positionKind].map((p: Position) => (
              <View key={p} style={{ flexGrow: 1 }}>
                <Button label={POSITION_WORDS[p]} kind={you.position === p ? 'primary' : 'secondary'}
                  onPress={() => void act((api, tok) => api.api.setPosition(tok, id, p))} />
              </View>
            ))}
          </View>
          <ObjectionForm onRaise={(text) => act((api, tok) => api.api.raiseObjection(tok, id, text))} label={positionKind === 'consent' ? 'I have an objection' : 'Explain a concern'} />
        </Card>
      ) : null}

      {objections.length ? (
        <>
          <SectionTitle>Objections ({open.length} open)</SectionTitle>
          {objections.map((o) => (
            <Card key={o.id}>
              <View style={{ flexDirection: 'row', alignItems: 'center' }}>
                <Text style={{ color: t.fg, fontWeight: '600', flex: 1 }}>{o.raisedBy.displayName}</Text>
                <Badge label={o.status} tone={o.status === 'resolved' ? 'ok' : o.status === 'withdrawn' ? 'muted' : 'danger'} />
              </View>
              <Body style={{ marginTop: 4, marginBottom: 0 }}>{o.text}</Body>
              {o.resolution ? <Text style={{ color: t.ok, fontSize: 13, marginTop: 4 }}>Resolved: {o.resolution}</Text> : null}
              {running && (o.status === 'raised' || o.status === 'resolving') ? (
                <ObjectionActions mine={o.raisedBy.did === me?.did} runner={you.isRunner} resolving={o.status === 'resolving'}
                  act={(action, resolution) => act((api, tok) => api.api.updateObjection(tok, o.id, action, resolution))} />
              ) : null}
            </Card>
          ))}
        </>
      ) : null}

      <SectionTitle>People</SectionTitle>
      {participants.map((p) => (
        <View key={p.did} style={{ flexDirection: 'row', alignItems: 'center', paddingVertical: 4 }}>
          <Text style={{ color: t.fg, flex: 1 }}>{p.displayName}{p.did === me?.did ? ' (you)' : ''}{p.role !== 'participant' ? ` · ${p.role}` : ''}</Text>
          {p.position ? <Badge label={POSITION_WORDS[p.position]} tone={p.position === 'block' ? 'danger' : 'ok'} /> : null}
        </View>
      ))}

      <Discussion comments={comments} canComment={you.isParticipant && ['draft', 'active', 'paused'].includes(d.status)} isProposer={you.isProposer}
        act={act} decisionId={id} defaultKind={current?.type === 'seek_advice' || current?.type === 'reactions' ? 'advice' : current?.type === 'clarifying_questions' ? 'clarification' : 'discussion'} />
    </Screen>
  );
}

type Act = ReturnType<typeof useLoad>['act'];

function Proposal({ data, act }: { data: DecisionDetail; act: Act }) {
  const t = useTheme();
  const { decision: d, proposalVersions, you } = data;
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(d.currentProposal);
  const [note, setNote] = useState('');
  const [history, setHistory] = useState(false);
  const canEdit = you.isProposer && ['draft', 'active', 'paused'].includes(d.status);
  return (
    <Card>
      <Text style={{ color: t.muted, fontSize: 12 }}>PROPOSAL{proposalVersions.length > 1 ? ` · version ${proposalVersions.length}` : ''}</Text>
      {editing ? (
        <>
          <Field label="Proposal" value={text} onChangeText={setText} multiline maxLength={20000} />
          <Field label="What changed (optional)" value={note} onChangeText={setNote} maxLength={500} />
          <Body muted style={{ fontSize: 13 }}>Positions already stated are cleared: people restate them on the new text.</Body>
          <View style={{ flexDirection: 'row', gap: 12 }}>
            <View style={{ flex: 1 }}><Button label="Save" onPress={() => void act((s, tok) => s.api.amendProposal(tok, d.id, text, note)).then((ok) => ok && setEditing(false))} /></View>
            <View style={{ flex: 1 }}><Button label="Cancel" kind="secondary" onPress={() => setEditing(false)} /></View>
          </View>
        </>
      ) : (
        <>
          <Text style={{ color: t.fg, fontSize: 16, lineHeight: 23, marginTop: 4 }} selectable>{d.currentProposal}</Text>
          <View style={{ flexDirection: 'row', gap: 16 }}>
            {canEdit ? <Button label="Amend" kind="link" onPress={() => { setText(d.currentProposal); setEditing(true); }} /> : null}
            {proposalVersions.length > 1 ? <Button label={history ? 'Hide history' : 'History'} kind="link" onPress={() => setHistory(!history)} /> : null}
          </View>
          {history ? proposalVersions.map((v) => (
            <View key={v.version} style={{ borderTopWidth: 0.5, borderColor: t.border, paddingTop: 6, marginTop: 6 }}>
              <Text style={{ color: t.muted, fontSize: 12 }}>v{v.version} · {v.editedBy} · {new Date(v.editedAt).toLocaleString()}{v.note ? ` · ${v.note}` : ''}</Text>
              <Text style={{ color: t.fg, fontSize: 14 }}>{v.text}</Text>
            </View>
          )) : null}
        </>
      )}
    </Card>
  );
}

function StepRow({ step, current, canReopen, onReopen }: {
  step: DecisionDetail['steps'][number]; current: boolean; canReopen: boolean; onReopen: (reason: string) => void;
}) {
  const t = useTheme();
  const [open, setOpen] = useState(false);
  const [reopening, setReopening] = useState(false);
  const [reason, setReason] = useState('');
  const mark = step.status === 'complete' ? '✓' : step.status === 'skipped' ? '–' : current ? '●' : '○';
  return (
    <View style={{ paddingVertical: 6 }}>
      <Pressable onPress={() => setOpen(!open)} accessibilityRole="button" style={{ flexDirection: 'row' }}>
        <Text style={{ color: current ? t.accent : step.status === 'complete' ? t.ok : t.muted, width: 22 }}>{mark}</Text>
        <Text style={{ color: current ? t.fg : t.muted, fontWeight: current ? '600' : '400', flex: 1 }}>{step.title}</Text>
      </Pressable>
      {current || open ? (
        <View style={{ marginLeft: 22 }}>
          <Text style={{ color: t.fg, fontSize: 14 }}>{step.description}</Text>
          {open ? <Text style={{ color: t.muted, fontSize: 13, marginTop: 4 }}>{step.guidance}</Text> : <Button label="How this step works" kind="link" onPress={() => setOpen(true)} />}
          {step.reopenReason ? <Text style={{ color: t.muted, fontSize: 12 }}>Reopened: {step.reopenReason}</Text> : null}
        </View>
      ) : null}
      {canReopen ? (
        reopening ? (
          <View style={{ marginLeft: 22 }}>
            <Field label="Why go back to this step?" value={reason} onChangeText={setReason} maxLength={1000} />
            <Button label="Reopen" kind="secondary" disabled={!reason.trim()} onPress={() => { onReopen(reason); setReopening(false); }} />
          </View>
        ) : <View style={{ marginLeft: 22 }}><Button label="Go back to this step" kind="link" onPress={() => setReopening(true)} /></View>
      ) : null}
    </View>
  );
}

function RunnerControls({ data, isLast, act, suggestedOutcome }: { data: DecisionDetail; isLast: boolean; act: Act; suggestedOutcome: string | null }) {
  const t = useTheme();
  const { decision: d, you } = data;
  // The outcome starts as the current proposal and follows its amendments until edited here.
  const [outcome, setOutcome] = useState(d.currentProposal);
  const [outcomeEdited, setOutcomeEdited] = useState(false);
  useEffect(() => { if (!outcomeEdited) setOutcome(d.currentProposal); }, [d.currentProposal, outcomeEdited]);
  const [rationale, setRationale] = useState('');
  const [confirmCancel, setConfirmCancel] = useState(false);
  const ai = useAiEnabled();
  const [check, setCheck] = useState<FinalizeCheck | null>(null);
  const [checking, setChecking] = useState(false);
  const finalize = () => act((s, tok) => s.api.finalizeDecision(tok, d.id, outcome, rationale)).then((ok) => { if (ok) setCheck(null); });
  // As in CoActOS: with the assistant set up, finalizing first checks the decision.
  const tryFinalize = async () => {
    if (!ai) return void finalize();
    setChecking(true);
    let c: FinalizeCheck | null = null;
    await act(async (s, tok) => { c = await s.api.finalizeCheck(tok, d.id); });
    setChecking(false);
    const r = c as FinalizeCheck | null;
    if (!r) return;
    if (r.canFinalize && !r.reason) return void finalize();
    setCheck(r);
  };
  const run = (action: 'start' | 'pause' | 'resume' | 'cancel' | 'advance', body: Record<string, unknown> = {}) =>
    void act((s, tok) => s.api.decisionAction(tok, d.id, action, body));
  return (
    <Card>
      <Text style={{ color: t.fg, fontWeight: '600' }}>{you.isProposer ? 'You are running this decision' : 'You are facilitating this decision'}</Text>
      {d.status === 'draft' ? <Button label="Start the process" onPress={() => run('start')} /> : null}
      {d.status === 'paused' ? <Button label="Resume" onPress={() => run('resume')} /> : null}
      {d.status === 'active' && !isLast ? (
        <View style={{ flexDirection: 'row', gap: 12 }}>
          <View style={{ flex: 2 }}><Button label="Next step" onPress={() => run('advance')} /></View>
          <View style={{ flex: 1 }}><Button label="Skip" kind="secondary" onPress={() => run('advance', { skip: true })} /></View>
        </View>
      ) : null}
      {d.status === 'active' && isLast ? (
        <>
          <Field label="What was decided" value={outcome} onChangeText={(v) => { setOutcome(v); setOutcomeEdited(true); }} multiline maxLength={8000} />
          {suggestedOutcome && suggestedOutcome !== outcome ? (
            <Button label="Use the assistant’s draft outcome" kind="link" onPress={() => { setOutcome(suggestedOutcome); setOutcomeEdited(true); }} />
          ) : null}
          <Field label="Why (optional)" value={rationale} onChangeText={setRationale} multiline maxLength={8000} />
          {you.finalizeBlockers.map((b) => <Text key={b} style={{ color: t.danger, fontSize: 13 }}>• {b}</Text>)}
          <Button label={checking ? 'The assistant is checking the decision…' : 'Finalize decision'} disabled={!you.canFinalize || !outcome.trim() || checking}
            busy={checking} onPress={() => void tryFinalize()} />
          {check ? (
            <View style={{ marginTop: 8 }}>
              {check.aiError ? <Text style={{ color: t.muted, fontSize: 12 }}>The assistant could not be reached ({check.aiError}); you can finalize without its summary.</Text> : null}
              {check.reason ? <Text style={{ color: check.canFinalize ? t.fg : t.danger, fontSize: 14, marginBottom: 4 }}>{check.reason}</Text> : null}
              {check.needsFinalReview && check.analysis?.result.proposalAnalysis?.flaggedSections?.length ? (
                <>
                  <Text style={{ color: t.muted, fontSize: 12 }}>Not discussed (AI-generated):</Text>
                  {check.analysis.result.proposalAnalysis.flaggedSections.map((f: string, i: number) => <Text key={i} style={{ color: t.fg, fontSize: 14 }}>• {f}</Text>)}
                </>
              ) : null}
              {check.warnings.map((w, i) => <Text key={i} style={{ color: t.fg, fontSize: 13 }}>• {w}</Text>)}
              {check.needsFinalReview ? (
                <Button label="Ask everyone to review the final proposal" onPress={() => void act((s, tok) => s.api.requestFinalReview(tok, d.id)).then((ok) => ok && setCheck(null))} />
              ) : null}
              {check.canFinalize ? (
                <View style={{ flexDirection: 'row', gap: 12 }}>
                  <View style={{ flex: 1 }}><Button label="Finalize anyway" onPress={() => void finalize()} /></View>
                  <View style={{ flex: 1 }}><Button label="Go back" kind="secondary" onPress={() => setCheck(null)} /></View>
                </View>
              ) : <Button label="Close" kind="link" onPress={() => setCheck(null)} />}
            </View>
          ) : null}
          <Text style={{ color: t.muted, fontSize: 12, marginTop: 4 }}>
            The record is then signed by {TEMPLATE_BY_TYPE[d.decisionType].attester === 'decider' ? 'the decider' : 'the facilitator (or the proposer if there is none)'} on their phone.
          </Text>
        </>
      ) : null}
      {d.status === 'active' ? <Button label="Pause" kind="link" onPress={() => run('pause')} /> : null}
      {['draft', 'active', 'paused'].includes(d.status) ? (
        confirmCancel
          ? <Button label="Yes, cancel this decision" kind="secondary" onPress={() => run('cancel')} />
          : <Button label="Cancel decision" kind="link" onPress={() => setConfirmCancel(true)} />
      ) : null}
    </Card>
  );
}

function ObjectionForm({ onRaise, label }: { onRaise: (text: string) => Promise<boolean>; label: string }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  if (!open) return <Button label={label} kind="link" onPress={() => setOpen(true)} />;
  return (
    <>
      <Field label="What harm would it cause?" value={text} onChangeText={setText} multiline maxLength={4000} />
      <Button label="Raise objection" kind="secondary" disabled={!text.trim()} onPress={() => void onRaise(text).then((ok) => ok && (setText(''), setOpen(false)))} />
    </>
  );
}

function ObjectionActions({ mine, runner, resolving, act }: {
  mine: boolean; runner: boolean; resolving: boolean; act: (action: 'withdraw' | 'resolving' | 'resolve', resolution?: string) => Promise<boolean>;
}) {
  const [resolution, setResolution] = useState('');
  const [resolvingOpen, setResolvingOpen] = useState(false);
  return (
    <View>
      <View style={{ flexDirection: 'row', gap: 16 }}>
        {mine ? <Button label="Withdraw" kind="link" onPress={() => void act('withdraw')} /> : null}
        {runner && !resolving ? <Button label="Working on it" kind="link" onPress={() => void act('resolving')} /> : null}
        {runner ? <Button label="Mark resolved" kind="link" onPress={() => setResolvingOpen(true)} /> : null}
      </View>
      {resolvingOpen ? (
        <>
          <Field label="How was it resolved?" value={resolution} onChangeText={setResolution} multiline maxLength={4000} />
          <Button label="Resolve" kind="secondary" disabled={!resolution.trim()} onPress={() => void act('resolve', resolution)} />
        </>
      ) : null}
    </View>
  );
}

function Discussion({ comments, canComment, isProposer, act, decisionId, defaultKind }: {
  comments: Comment[]; canComment: boolean; isProposer: boolean; act: Act; decisionId: string; defaultKind: string;
}) {
  const t = useTheme();
  const [text, setText] = useState('');
  const [kind, setKind] = useState<string | null>(null);
  const [replyTo, setReplyTo] = useState<Comment | null>(null);
  const top = comments.filter((c) => !c.parentId);
  const replies = (id: string) => comments.filter((c) => c.parentId === id);
  const k = kind ?? defaultKind;
  const post = () => void act((s, tok) => s.api.addDecisionComment(tok, decisionId, text, { kind: replyTo ? 'discussion' : k, parentId: replyTo?.id }))
    .then((ok) => ok && (setText(''), setReplyTo(null)));

  const one = (c: Comment, depth: number) => (
    <View key={c.id} style={{ marginLeft: depth * 16, paddingVertical: 6, borderTopWidth: depth ? 0 : 0.5, borderColor: t.border }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap' }}>
        <Text style={{ color: t.fg, fontWeight: '600', marginRight: 6 }}>{c.author.displayName}</Text>
        {c.kind !== 'discussion' ? <Badge label={COMMENT_KINDS[c.kind] ?? c.kind} tone={c.kind === 'suggestion' ? 'accent' : 'muted'} /> : null}
        {c.suggestionStatus && c.suggestionStatus !== 'pending' ? <Badge label={c.suggestionStatus} tone={c.suggestionStatus === 'integrated' ? 'ok' : 'muted'} /> : null}
        <Text style={{ color: t.muted, fontSize: 12 }}>{new Date(c.createdAt).toLocaleString()}</Text>
      </View>
      <Text style={{ color: t.fg, fontSize: 15, marginTop: 2 }}>{c.content}</Text>
      <View style={{ flexDirection: 'row', gap: 16 }}>
        {canComment && depth === 0 ? <Button label="Reply" kind="link" onPress={() => setReplyTo(c)} /> : null}
        {isProposer && c.suggestionStatus === 'pending' ? (
          <>
            <Button label="Integrated" kind="link" onPress={() => void act((s, tok) => s.api.setSuggestionStatus(tok, c.id, 'integrated'))} />
            <Button label="Decline" kind="link" onPress={() => void act((s, tok) => s.api.setSuggestionStatus(tok, c.id, 'declined'))} />
          </>
        ) : null}
      </View>
      {replies(c.id).map((r) => one(r, depth + 1))}
    </View>
  );

  return (
    <>
      <SectionTitle>Discussion ({comments.length})</SectionTitle>
      {top.map((c) => one(c, 0))}
      {canComment ? (
        <View style={{ marginTop: 8 }}>
          {replyTo ? (
            <Text style={{ color: t.muted, fontSize: 13 }}>Replying to {replyTo.author.displayName} · <Text style={{ color: t.accent }} onPress={() => setReplyTo(null)}>cancel</Text></Text>
          ) : (
            <Segmented label="Add" value={k} onChange={setKind}
              options={[['discussion', 'Comment'], ['clarification', 'Question'], ['suggestion', 'Suggestion'], ['advice', 'Advice']]} />
          )}
          <Field label={replyTo ? 'Your reply' : 'Your contribution'} value={text} onChangeText={setText} multiline maxLength={8000} />
          <Button label="Post" kind="secondary" disabled={!text.trim()} onPress={post} />
        </View>
      ) : null}
    </>
  );
}

function Record({ data, onSign, onWithdraw }: { data: DecisionDetail; base: string; onSign: (ceremonyId: string) => void; onWithdraw: () => void }) {
  const t = useTheme();
  const { me, session } = useOrg();
  const rec = data.record!;
  const signer = rec.ceremony.signers[0];
  const myTurn = rec.ceremony.waitingFor?.did === me?.did;
  const [check, setCheck] = useState<string | null>(null);
  const verify = async () => {
    if (!session) return;
    try {
      const r = await session.api.decisionRecords(await session.token(), data.decision.id);
      setCheck(r.unchanged ? '✓ Unchanged since the decision was recorded.' : '⚠ Changed since the decision was recorded.');
    } catch (e) {
      setCheck(`⚠ ${(e as Error).message}`);
    }
  };
  return (
    <Card>
      <Text style={{ color: t.muted, fontSize: 12 }}>DECISION RECORD</Text>
      <Text style={{ color: t.fg, fontSize: 16, fontWeight: '600', marginTop: 4 }}>{rec.outcome}</Text>
      {rec.rationale ? <Text style={{ color: t.fg, fontSize: 14, marginTop: 4 }}>{rec.rationale}</Text> : null}
      {signer?.signedAt ? (
        <Text style={{ color: t.ok, fontSize: 13, marginTop: 8 }}>✓ Signed by {signer.displayName} on {new Date(signer.signedAt).toLocaleString()}</Text>
      ) : (
        <Text style={{ color: t.muted, fontSize: 13, marginTop: 8 }}>Waiting for {signer?.displayName}’s signature.</Text>
      )}
      <Text style={{ color: t.muted, fontSize: 12, marginTop: 4 }}>Fingerprint: {artifactDigestHint(rec.record)}</Text>
      {rec.aiSummary ? (
        <View style={{ marginTop: 10, paddingTop: 8, borderTopWidth: 0.5, borderColor: t.border }}>
          <Text style={{ color: t.muted, fontSize: 12 }}>SUMMARY · AI-generated ({rec.aiSummary.model}), not part of the signed record</Text>
          {rec.aiSummary.summary ? <Text style={{ color: t.fg, fontSize: 14, marginTop: 4 }}>{rec.aiSummary.summary}</Text> : null}
          {rec.aiSummary.keyDiscussionPoints?.length ? (
            <View style={{ marginTop: 4 }}>
              <Text style={{ color: t.muted, fontSize: 12 }}>Key discussion points</Text>
              {rec.aiSummary.keyDiscussionPoints.map((x, i) => <Text key={i} style={{ color: t.fg, fontSize: 14 }}>• {x}</Text>)}
            </View>
          ) : null}
          {rec.aiSummary.integratedSuggestions?.length ? (
            <View style={{ marginTop: 4 }}>
              <Text style={{ color: t.muted, fontSize: 12 }}>Suggestions taken in</Text>
              {rec.aiSummary.integratedSuggestions.map((x, i) => <Text key={i} style={{ color: t.fg, fontSize: 14 }}>• {x}</Text>)}
            </View>
          ) : null}
          <Text style={{ color: t.muted, fontSize: 12, marginTop: 4 }}>{rec.aiSummary.participantCount} people took part · {rec.aiSummary.commentCount} comments</Text>
        </View>
      ) : null}
      {myTurn ? (IS_WEB
        ? <Body muted style={{ marginTop: 8, marginBottom: 0 }}>Sign it in the CoActOS app on your phone.</Body>
        : <Button label="Review and sign the record" onPress={() => onSign(rec.ceremony.id)} />) : null}
      {data.decision.status === 'finalizing' && data.you.isRunner ? <Button label="Take back and correct the record" kind="link" onPress={onWithdraw} /> : null}
      {signer?.signedAt ? (
        <>
          <Button label="Check the recorded positions and objections" kind="link" onPress={() => void verify()} />
          {check ? <Text style={{ color: check.startsWith('✓') ? t.ok : t.danger, fontSize: 13 }}>{check}</Text> : null}
        </>
      ) : null}
    </Card>
  );
}
