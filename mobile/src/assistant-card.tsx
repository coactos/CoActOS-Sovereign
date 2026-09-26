/**
 * The AI assistant on a decision: review the proposal, pull suggestions out of
 * the discussion, and check before finalizing. Shown only when the instance
 * has an AI provider set up. Results are labeled as AI-generated and shared
 * with everyone in the decision.
 */
import { useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import type { AnalysisKind, AssistantView, FinalReview } from '@coactos/client-core';
import { useLoad } from './use-load';
import { Badge, Body, Button, Card, ErrorText, Field, useTheme } from './ui';

const ASK: Record<AnalysisKind, string> = {
  proposal: 'Review the proposal',
  suggestions: 'Pull suggestions from the discussion',
  finalize: 'Check before finalizing',
};
const CLARITY: Record<string, string> = { clear: 'Clear', mostly_clear: 'Mostly clear', unclear: 'Unclear' };
const ALIGNMENT: Record<string, string> = { aligned: 'Fits our purpose', partly: 'Partly fits our purpose', unclear: 'Fit with purpose unclear', in_tension: 'In tension with our purpose' };
const RECOMMENDATION: Record<string, [string, 'ok' | 'accent' | 'danger']> = {
  proceed: ['Ready to finalize', 'ok'],
  review_needed: ['Some things are still open', 'accent'],
  notify_participants: ['Ask people to review first', 'danger'],
};

export function AssistantCard({ decisionId, status, hasComments, onDraft }: {
  decisionId: string; status: string; hasComments: boolean; onDraft: (text: string | null) => void;
}) {
  const t = useTheme();
  // Reloaded when the decision moves on (e.g. finalizing runs a fresh check).
  const { data, error, act } = useLoad((s, tok) => s.api.decisionAssistant(tok, decisionId), [decisionId, status]);
  const [busy, setBusy] = useState<AnalysisKind | null>(null);
  const draft = data?.analyses.finalize?.result.draftOutcome as string | undefined;
  useEffect(() => { onDraft(draft || null); }, [draft, onDraft]);

  if (!data?.enabled) return null;
  const running = ['active', 'paused', 'finalizing'].includes(status);
  const ask = (kind: AnalysisKind) => {
    setBusy(kind);
    void act((s, tok) => s.api.askDecisionAssistant(tok, decisionId, kind)).finally(() => setBusy(null));
  };
  const kinds: AnalysisKind[] = ['proposal', ...(hasComments ? ['suggestions' as const] : []), ...(running ? ['finalize' as const] : [])];

  const review = data.finalReview && !data.finalReview.stale && status === 'active' ? data.finalReview : null;
  return (
    <>
    {review ? <FinalReviewBox fr={review} respond={(approved, feedback) => act((s, tok) => s.api.respondFinalReview(tok, decisionId, approved, feedback))} /> : null}
    <Card>
      <Text style={{ color: t.muted, fontSize: 12 }}>AI ASSISTANT</Text>
      <Text style={{ color: t.muted, fontSize: 12, marginBottom: 4 }}>
        AI-generated and can be wrong. It sees this decision (not chat), with names replaced before anything leaves this instance.
      </Text>
      <ErrorText error={error} />
      {data.analyses.proposal ? <Proposal a={data.analyses.proposal} /> : null}
      {data.analyses.suggestions ? <Suggestions a={data.analyses.suggestions} /> : null}
      {data.analyses.finalize ? <Finalize a={data.analyses.finalize} /> : null}
      {data.canUse ? (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 14 }}>
          {kinds.map((k) => (
            <Button key={k} kind="link" label={busy === k ? 'Thinking…' : data.analyses[k] ? `${ASK[k]} again` : ASK[k]}
              disabled={busy !== null} onPress={() => ask(k)} />
          ))}
        </View>
      ) : null}
    </Card>
    </>
  );
}

function FinalReviewBox({ fr, respond }: { fr: FinalReview; respond: (approved: boolean, feedback: string) => Promise<boolean> }) {
  const t = useTheme();
  const [asking, setAsking] = useState(false);
  const [feedback, setFeedback] = useState('');
  const waiting = fr.responses.filter((r) => r.approved === null).length;
  return (
    <Card>
      <Text style={{ color: t.fg, fontSize: 16, fontWeight: '600' }}>Final review of the proposal</Text>
      <Text style={{ color: t.muted, fontSize: 13, marginTop: 2 }}>
        {fr.requestedBy} asked everyone to confirm the final proposal: it contains content that was not discussed.
      </Text>
      {fr.flaggedSections.length ? (
        <View style={{ marginTop: 6 }}>
          <Text style={{ color: t.muted, fontSize: 12 }}>Not discussed (AI-generated)</Text>
          {fr.flaggedSections.map((f, i) => <Text key={i} style={{ color: t.fg, fontSize: 14 }}>• {f}</Text>)}
        </View>
      ) : null}
      <View style={{ marginTop: 6 }}>
        {fr.responses.map((r) => (
          <Text key={r.did} style={{ color: t.fg, fontSize: 13 }}>
            {r.displayName}: {r.approved === null ? 'not yet' : r.approved ? 'approved' : `asked for changes — ${r.feedback}`}
          </Text>
        ))}
        {waiting ? <Text style={{ color: t.muted, fontSize: 12 }}>Waiting for {waiting}.</Text> : null}
      </View>
      {fr.you.mustRespond ? (
        asking ? (
          <>
            <Field label="What should change?" value={feedback} onChangeText={setFeedback} multiline maxLength={2000} />
            <View style={{ flexDirection: 'row', gap: 12 }}>
              <View style={{ flex: 1 }}><Button label="Send" disabled={!feedback.trim()} onPress={() => void respond(false, feedback.trim())} /></View>
              <View style={{ flex: 1 }}><Button label="Cancel" kind="secondary" onPress={() => setAsking(false)} /></View>
            </View>
          </>
        ) : (
          <View style={{ flexDirection: 'row', gap: 12 }}>
            <View style={{ flex: 1 }}><Button label="I approve it" onPress={() => void respond(true, '')} /></View>
            <View style={{ flex: 1 }}><Button label="Ask for changes" kind="secondary" onPress={() => setAsking(true)} /></View>
          </View>
        )
      ) : null}
    </Card>
  );
}

type Analysis = NonNullable<AssistantView['analyses'][AnalysisKind]>;

function Meta({ a }: { a: Analysis }) {
  const t = useTheme();
  return (
    <Text style={{ color: t.muted, fontSize: 11, marginTop: 2 }}>
      Asked by {a.askedBy} · {new Date(a.createdAt).toLocaleString()} · {a.model}
    </Text>
  );
}

function List({ title, items }: { title: string; items: string[] }) {
  const t = useTheme();
  if (!items?.length) return null;
  return (
    <View style={{ marginTop: 6 }}>
      <Text style={{ color: t.muted, fontSize: 12 }}>{title}</Text>
      {items.map((x, i) => <Text key={i} style={{ color: t.fg, fontSize: 14 }}>• {x}</Text>)}
    </View>
  );
}

function Proposal({ a }: { a: Analysis }) {
  const t = useTheme();
  const r = a.result;
  return (
    <View style={{ marginTop: 6, paddingBottom: 8, borderBottomWidth: 0.5, borderColor: t.border }}>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center' }}>
        <Text style={{ color: t.fg, fontWeight: '600', marginRight: 6 }}>Proposal review</Text>
        <Badge label={CLARITY[r.clarity?.rating] ?? 'Clarity'} tone={r.clarity?.rating === 'unclear' ? 'danger' : 'muted'} />
        {r.purposeAlignment ? <Badge label={ALIGNMENT[r.purposeAlignment.rating] ?? ''} tone={r.purposeAlignment.rating === 'aligned' ? 'ok' : r.purposeAlignment.rating === 'in_tension' ? 'danger' : 'muted'} /> : null}
      </View>
      {r.summary ? <Body style={{ marginTop: 4, marginBottom: 0, fontSize: 14 }}>{r.summary}</Body> : null}
      <List title="Could be clearer" items={r.clarity?.notes} />
      <List title="Missing information" items={r.missingInformation} />
      <List title="Questions people may ask" items={r.likelyQuestions} />
      <List title="Risks to discuss" items={r.risks} />
      {r.purposeAlignment?.explanation ? (
        <List title="Purpose" items={[r.purposeAlignment.explanation, ...(r.purposeAlignment.values ?? []).map((v: { value: string; note: string }) => `${v.value}: ${v.note}`)]} />
      ) : null}
      <Meta a={a} />
    </View>
  );
}

function Suggestions({ a }: { a: Analysis }) {
  const t = useTheme();
  const r = a.result;
  return (
    <View style={{ marginTop: 6, paddingBottom: 8, borderBottomWidth: 0.5, borderColor: t.border }}>
      <Text style={{ color: t.fg, fontWeight: '600' }}>Suggestions from the discussion</Text>
      {(r.suggestions ?? []).map((s: { text: string; alreadyInProposal: boolean; basedOn: Array<{ author: string }> }, i: number) => (
        <Text key={i} style={{ color: t.fg, fontSize: 14, marginTop: 4 }}>
          • {s.text}
          <Text style={{ color: t.muted, fontSize: 12 }}>
            {s.basedOn?.length ? ` — from ${[...new Set(s.basedOn.map((b) => b.author))].join(', ')}` : ''}{s.alreadyInProposal ? ' · already in the proposal' : ''}
          </Text>
        </Text>
      ))}
      {!r.suggestions?.length ? <Body muted style={{ fontSize: 14 }}>No concrete suggestions found.</Body> : null}
      <List title="Themes" items={r.themes} />
      <Meta a={a} />
    </View>
  );
}

function Finalize({ a }: { a: Analysis }) {
  const t = useTheme();
  const r = a.result;
  const [label, tone] = RECOMMENDATION[r.recommendation] ?? ['Check', 'muted'];
  const open = [
    ...(r.pendingSuggestions ?? []).map((x: { author: string; content: string }) => `Suggestion from ${x.author} not yet taken up or declined: ${x.content}`),
    ...(r.unansweredQuestions ?? []).map((x: { author: string; content: string }) => `Question from ${x.author} without an answer: ${x.content}`),
    ...(r.openObjections ?? []).map((x: { author: string; text: string }) => `Objection from ${x.author} still open: ${x.text}`),
  ];
  return (
    <View style={{ marginTop: 6, paddingBottom: 8 }}>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center' }}>
        <Text style={{ color: t.fg, fontWeight: '600', marginRight: 6 }}>Before finalizing</Text>
        <Badge label={label} tone={tone as 'ok'} />
      </View>
      {r.summary ? <Body style={{ marginTop: 4, marginBottom: 0, fontSize: 14 }}>{r.summary}</Body> : null}
      {r.proposalAnalysis?.hasUnreviewedContent ? (
        <List title="In the proposal but never discussed" items={[...r.proposalAnalysis.flaggedSections, ...(r.proposalAnalysis.explanation ? [r.proposalAnalysis.explanation] : [])]} />
      ) : null}
      <List title="Still open" items={open} />
      <List title="Key points" items={r.keyPoints} />
      <List title="Taken into the proposal" items={r.integratedSuggestions} />
      {r.draftOutcome ? <List title="Draft outcome (the runner can use it when finalizing)" items={[r.draftOutcome]} /> : null}
      <Meta a={a} />
    </View>
  );
}
