/** Propose something: pick a decision process, write the proposal, choose who takes part. */
import { useEffect, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { DECISION_TEMPLATES, type DecisionType } from '@coactos/client-core';
import { useOrg } from '../../../org-context';
import { useLoad } from '../../../use-load';
import { orgParam } from '../../../session';
import { Body, Button, Card, Checkbox, ErrorText, Field, Screen, SectionTitle, Segmented, useTheme } from '../../../ui';

export default function NewDecision() {
  const t = useTheme();
  const router = useRouter();
  const { circleId, tensionId } = useLocalSearchParams<{ circleId?: string; tensionId?: string }>();
  const { session, me } = useOrg();
  const { data } = useLoad(async (s, tok) => {
    const [circle, members, tension] = await Promise.all([
      circleId ? s.api.circle(tok, circleId) : Promise.resolve(null),
      s.api.members(tok),
      tensionId ? s.api.tension(tok, tensionId) : Promise.resolve(null),
    ]);
    return { circle, members: members.members, tension: tension?.tension ?? null };
  }, [circleId, tensionId]);
  const [type, setType] = useState<DecisionType>('consent');
  const [title, setTitle] = useState('');
  const [proposal, setProposal] = useState('');
  const [mode, setMode] = useState<'async' | 'realtime'>('async');
  const [picked, setPicked] = useState<Set<string> | null>(null);
  const [facilitator, setFacilitator] = useState<string>('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Defaults: the group's members (or nobody else at organization level); a tension pre-fills the proposal.
  const people = data ? (data.circle ? data.circle.members : data.members).filter((p) => p.did !== me?.did) : [];
  const chosen = picked ?? new Set(data?.circle ? people.map((p) => p.did) : []);
  useEffect(() => {
    if (!data?.tension) return;
    setTitle((v) => v || data.tension!.title);
    setProposal((v) => v || data.tension!.description || data.tension!.title);
  }, [data?.tension]);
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
      const base = { circleId: circleId || null, title, proposal, decisionType: type, mode, participants: [...chosen], facilitator: facilitator || undefined };
      const d = tensionId
        ? await session.api.tensionToProposal(await session.token(), tensionId, base)
        : await session.api.createDecision(await session.token(), base);
      router.replace(`/org/${orgParam(session.instance)}/decision/${d.decision.id}` as never);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  const template = DECISION_TEMPLATES.find((x) => x.type === type)!;
  return (
    <Screen title={data?.circle ? `Propose in ${data.circle.circle.name}` : 'Propose something'} onBack={() => router.back()}>
      <SectionTitle>How will it be decided?</SectionTitle>
      {DECISION_TEMPLATES.map((x) => (
        <Pressable key={x.type} accessibilityRole="radio" accessibilityState={{ selected: x.type === type }} onPress={() => setType(x.type)}
          style={{ padding: 10, borderRadius: 8, borderWidth: 1, borderColor: x.type === type ? t.accent : t.border, marginBottom: 6 }}>
          <Text style={{ color: x.type === type ? t.accent : t.fg, fontWeight: '600' }}>{x.name}</Text>
          <Text style={{ color: t.muted, fontSize: 13 }}>{x.summary}</Text>
        </Pressable>
      ))}
      <Card>
        <Body muted style={{ marginBottom: 4 }}>{template.description}</Body>
        <Text style={{ color: t.muted, fontSize: 13 }}>Steps: {template.steps.map((s) => s.title).join(' → ')}</Text>
      </Card>
      <Field label="Title" value={title} onChangeText={setTitle} maxLength={200} />
      <Field label={type === 'advice' || type === 'consultative' || type === 'individual_action' ? 'What you intend to decide' : 'Proposal'}
        value={proposal} onChangeText={setProposal} multiline maxLength={20000} />
        <Segmented label="How will you run it?" value={mode} onChange={setMode} options={[['async', 'Over time'], ['realtime', 'Live session']]} />
        <SectionTitle>Who takes part</SectionTitle>
        {people.length ? people.map((p) => (
          <Checkbox key={p.did} label={p.displayName} checked={chosen.has(p.did)} onChange={(on) => toggle(p.did, on)} />
        )) : <Body muted>Nobody else yet.</Body>}
        {chosen.size ? (
          <Segmented label="Facilitator (optional)" value={facilitator} onChange={setFacilitator}
            options={[['', 'None'], ...people.filter((p) => chosen.has(p.did)).slice(0, 3).map((p): [string, string] => [p.did, p.displayName])]} />
        ) : null}
      <ErrorText error={error} />
      <View style={{ marginBottom: 24 }}>
        <Button label="Create draft" onPress={create} busy={busy} disabled={!title.trim() || !proposal.trim()} />
      </View>
    </Screen>
  );
}
