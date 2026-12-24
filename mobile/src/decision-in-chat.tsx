/** A decision as it appears in the chat it was proposed in: people can answer without leaving the conversation. */
import { useEffect, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { POSITION_WORDS, TEMPLATE_BY_TYPE, type DecisionDetail } from '@coactos/client-core';
import { Avatars } from './avatar';
import { DECISION_STATUS } from './decision-words';
import { orgParam } from './session';
import { useLoad } from './use-load';
import { useTheme } from './theme';
import { Actions, Button, ErrorText, Field, Note } from './ui';

/** What to say about where it stands. */
export function standing(d: DecisionDetail): { text: string; tone: 'ok' | 'muted' | 'danger' } {
  const open = d.objections.filter((o) => o.status === 'raised' || o.status === 'resolving').length;
  const answered = d.participants.filter((p) => p.position).length;
  const asksConsent = d.steps.some((s) => s.positions === 'consent');
  if (d.decision.status === 'completed') return { text: asksConsent && !d.objections.length ? 'Decided: no objections' : 'Decided', tone: 'ok' };
  if (d.decision.status === 'finalizing') return { text: `Waiting for ${d.record?.ceremony.waitingFor?.displayName ?? 'someone'} to sign`, tone: 'muted' };
  if (d.decision.status !== 'active') return { text: DECISION_STATUS[d.decision.status], tone: 'muted' };
  if (open) return { text: `${open} ${open === 1 ? 'concern' : 'concerns'} to work through`, tone: 'danger' };
  return { text: answered ? `${answered} of ${d.participants.length} answered` : 'Waiting for answers', tone: 'muted' };
}

export function DecisionInChat({ id, title }: { id: string; title: string }) {
  const t = useTheme();
  const router = useRouter();
  const { data, error, act, reload, session } = useLoad((s, tok) => s.api.decision(tok, id), [id]);
  const [concern, setConcern] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const live = data !== null && ['draft', 'active', 'paused', 'finalizing'].includes(data.decision.status);
  // Others answer while the chat is open.
  useEffect(() => {
    if (!live) return;
    const timer = setInterval(() => { void reload(); }, 15_000);
    return () => clearInterval(timer);
  }, [live, reload]);
  const open = () => session && router.push(`/org/${orgParam(session.instance)}/decision/${id}` as never);
  const asking = data?.decision.status === 'active' ? data.steps.find((s) => s.positions && (s.status === 'in_progress' || s.status === 'complete')) : undefined;
  const mayAnswer = Boolean(asking && data?.you.isParticipant);
  const agree = asking?.positions === 'consent' ? 'no_objection' as const : 'agree' as const;
  const run = async (fn: Parameters<typeof act>[0]) => { setBusy(true); const ok = await act(fn); setBusy(false); return ok; };
  const now = data ? standing(data) : null;

  return (
    <View style={{ alignSelf: 'stretch', borderWidth: 2, borderColor: t.accent, borderRadius: 18, backgroundColor: t.card, padding: 16, marginVertical: 8 }}>
      <Pressable onPress={open} accessibilityRole="link">
        <Text style={{ color: t.muted, fontSize: 14 }}>{data ? TEMPLATE_BY_TYPE[data.decision.decisionType].name : 'Decision'}</Text>
        <Text style={{ color: t.fg, fontSize: 18, lineHeight: 24, fontWeight: '700', marginTop: 2 }}>{data?.decision.title ?? title}</Text>
        {data && data.decision.currentProposal !== data.decision.title ? <Text numberOfLines={4} style={{ color: t.fg, fontSize: 15, lineHeight: 21, marginTop: 4 }}>{data.decision.currentProposal}</Text> : null}
      </Pressable>
      {data && data.participants.some((p) => p.position) ? <View style={{ marginTop: 10 }}><Avatars people={data.participants.filter((p) => p.position)} /></View> : null}
      {now ? (
        <Text style={{ alignSelf: 'stretch', color: { ok: t.ok, muted: t.muted, danger: t.danger }[now.tone], backgroundColor: { ok: t.okTint, muted: t.bubble, danger: t.dangerTint }[now.tone], borderRadius: 10, overflow: 'hidden', paddingHorizontal: 12, paddingVertical: 8, marginTop: 10, fontSize: 15, fontWeight: '600' }}>{now.text}</Text>
      ) : null}
      <ErrorText error={error} />
      {mayAnswer && data?.you.position ? <Note>You said: {POSITION_WORDS[data.you.position]}.</Note> : null}
      {concern !== null ? (
        <View style={{ marginTop: 10 }}>
          <Field label="What worries you about it?" value={concern} onChangeText={setConcern} multiline maxLength={4000} autoFocus />
          <Actions>
            <Button label="Share with the group" busy={busy} disabled={!concern.trim()} onPress={() => void run((s, tok) => s.api.raiseObjection(tok, id, concern.trim())).then((ok) => { if (ok) setConcern(null); })} />
            <Button label="Cancel" kind="link" onPress={() => setConcern(null)} />
          </Actions>
        </View>
      ) : (
        <Actions>
          {mayAnswer && data?.you.position !== agree ? <Button label={POSITION_WORDS[agree]} busy={busy} onPress={() => void run((s, tok) => s.api.setPosition(tok, id, agree))} /> : null}
          {mayAnswer ? <Button label="I have a concern" kind="secondary" onPress={() => setConcern('')} /> : null}
          <Button label="Open" kind="link" onPress={open} />
        </Actions>
      )}
    </View>
  );
}
