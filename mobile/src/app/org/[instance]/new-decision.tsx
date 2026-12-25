/** Propose something: pick a decision process, write the proposal, choose who takes part. */
import { useEffect, useState } from 'react';
import { Pressable, Text } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { peopleOnly, DECISION_TEMPLATES, type DecisionType } from '@coactos/client-core';
import { useOrg } from '../../../org-context';
import { useLoad } from '../../../use-load';
import { orgParam } from '../../../session';
import { Body, Button, Card, Checkbox, ErrorText, Field, Screen, SectionTitle, Segmented, useTheme } from '../../../ui';

export default function NewDecision() {
  const t = useTheme();
  const router = useRouter();
  const { circleId: circleParam, tensionId, conversationId, voteId } = useLocalSearchParams<{ circleId?: string; tensionId?: string; conversationId?: string; voteId?: string }>();
  const { session, me } = useOrg();
  const { data, error: loadError } = useLoad(async (s, tok) => {
    const [chat, vote, tension] = await Promise.all([
      conversationId ? s.api.chatConversation(tok, conversationId) : null,
      voteId ? s.api.vote(tok, voteId) : null,
      tensionId ? s.api.tension(tok, tensionId) : null,
    ]);
    // Proposed in a chat, or after a vote: it belongs where that does.
    const circleId = chat?.circleId ?? vote?.vote.circleId ?? circleParam ?? null;
    const [circle, members] = await Promise.all([circleId ? s.api.circle(tok, circleId) : null, s.api.members(tok)]);
    return { circleId, circle, members: members.members, tension: tension?.tension ?? null, vote };
  }, [circleParam, tensionId, conversationId, voteId]);
  const [type, setType] = useState<DecisionType>('consent');
  const [title, setTitle] = useState('');
  const [proposal, setProposal] = useState('');
  const [mode, setMode] = useState<'async' | 'realtime'>('async');
  // In a chat the talking has usually happened, so people are asked for their answer at once.
  const [when, setWhen] = useState<'ask' | 'steps' | 'draft'>(conversationId || voteId ? 'ask' : 'draft');
  const [picked, setPicked] = useState<Set<string> | null>(null);
  const [facilitator, setFacilitator] = useState<string>('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Defaults: the group's members (or nobody else at organization level); a tension pre-fills the proposal.
  const people = data ? peopleOnly<{ did: string; displayName: string; agent?: unknown }>(data.circle ? data.circle.members : data.members).filter((p) => p.did !== me?.did) : [];
  const chosen = picked ?? new Set(data?.vote ? data.vote.voters.map((p) => p.did).filter((d) => d !== me?.did) : data?.circle ? people.map((p) => p.did) : []);
  useEffect(() => {
    if (!data?.tension) return;
    setTitle((v) => v || data.tension!.title);
    setProposal((v) => v || data.tension!.description || data.tension!.title);
  }, [data?.tension]);
  useEffect(() => {
    if (!data?.vote) return;
    const { vote: v, results: r } = data.vote;
    const won = r?.winner && r.winner !== 'tie' && v.voteType !== 'yes_no' ? v.options.find((o) => o.id === r.winner)?.label : null;
    setTitle((x) => x || (won ? `${v.title}: ${won}` : v.title).slice(0, 200));
    setProposal((x) => x || [won ?? v.title, v.description].filter(Boolean).join('\n\n'));
  }, [data?.vote]);
  const canAsk = DECISION_TEMPLATES.find((x) => x.type === type)!.steps.some((s) => s.positions);
  const starting = when === 'ask' && !canAsk ? 'steps' : when;
  const toggle = (did: string, on: boolean) => {
    const next = new Set(chosen);
    if (on) next.add(did); else next.delete(did);
    setPicked(next);
  };

  const create = async () => {
    if (!session) return;
    setBusy(true);
    setError(null);
    try {
      const base = { circleId: data?.circleId ?? null, ...(conversationId ? { conversationId } : {}), ...(voteId ? { voteId } : {}), title, proposal, decisionType: type, mode, participants: [...chosen], facilitator: facilitator || undefined };
      const d = tensionId
        ? await session.api.tensionToProposal(await session.token(), tensionId, base)
        : await session.api.createDecision(await session.token(), base);
      const tok = await session.token();
      if (starting !== 'draft') await session.api.decisionAction(tok, d.decision.id, 'start', starting === 'ask' ? { askNow: true } : {});
      if (conversationId) {
        // The chat carries a pointer; the decision itself is an ordinary shared record.
        await (await session.chat()).send(conversationId, { t: 'decision', decisionId: d.decision.id, title: d.decision.title });
        router.back();
        return;
      }
      router.replace(`/org/${orgParam(session.instance)}/decision/${d.decision.id}` as never);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  const template = DECISION_TEMPLATES.find((x) => x.type === type)!;
  const [allTypes, setAllTypes] = useState(false);
  const shownTypes = allTypes ? DECISION_TEMPLATES : [template];
  return (
    <Screen title={data?.circle ? `Propose in ${data.circle.circle.name}` : 'Propose something'} onBack={() => router.back()}>
      <ErrorText error={loadError} />
      <Field label="Title" value={title} onChangeText={setTitle} maxLength={200} placeholder="Spring concert tickets are pay-what-you-can" />
      <Field label={type === 'advice' || type === 'consultative' || type === 'individual_action' ? 'What you intend to decide' : 'Proposal'}
        value={proposal} onChangeText={setProposal} multiline maxLength={20000} />
      <SectionTitle>How it’s decided</SectionTitle>
      {shownTypes.map((x) => (
        <Pressable key={x.type} accessibilityRole="radio" aria-checked={x.type === type} onPress={() => { setType(x.type); setAllTypes(false); }}
          style={{ padding: 16, borderRadius: 18, borderWidth: x.type === type ? 2 : 1, borderColor: x.type === type ? t.accent : t.border, backgroundColor: t.card, marginBottom: 10 }}>
          <Text style={{ color: t.fg, fontSize: 17, fontWeight: '700' }}>{x.name}</Text>
          <Text style={{ color: t.muted, fontSize: 15, lineHeight: 21 }}>{x.type === type && !allTypes ? x.description : x.summary}</Text>
          {x.type === type && !allTypes ? <Text style={{ color: t.muted, fontSize: 14, lineHeight: 20, marginTop: 6 }}>Steps: {x.steps.map((s) => s.title).join(' → ')}</Text> : null}
        </Pressable>
      ))}
      {allTypes ? null : <Button label="Decide another way" kind="link" onPress={() => setAllTypes(true)} />}
      <SectionTitle>How it starts</SectionTitle>
      <Segmented label="Start" hideLabel value={starting} onChange={setWhen}
        options={[...(canAsk ? [['ask', 'Ask everyone now'] as ['ask', string]] : []), ['steps', 'Go through every step'], ['draft', 'Save as a draft']]} />
      <Segmented label="How will you run it?" value={mode} onChange={setMode} options={[['async', 'Over time'], ['realtime', 'Live session']]} />
      <SectionTitle>Who takes part</SectionTitle>
      <Card>
        {people.length ? people.map((p) => (
          <Checkbox key={p.did} label={p.displayName} checked={chosen.has(p.did)} onChange={(on) => toggle(p.did, on)} />
        )) : <Body muted>Nobody else yet.</Body>}
      </Card>
      {chosen.size ? (
        <Segmented label="Facilitator (optional)" value={facilitator} onChange={setFacilitator}
          options={[['', 'None'], ...people.filter((p) => chosen.has(p.did)).map((p): [string, string] => [p.did, p.displayName])]} />
      ) : null}
      <ErrorText error={error} />
      <Button label={conversationId ? 'Propose in the chat' : starting === 'draft' ? 'Create draft' : 'Propose'} onPress={create} busy={busy} disabled={!data || !title.trim() || !proposal.trim()} />
    </Screen>
  );
}
