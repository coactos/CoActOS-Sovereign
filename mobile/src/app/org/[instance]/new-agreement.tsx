/** Start an agreement from a template: who signs it, and how many must sign for it to take effect. */
import { useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { peopleOnly, AGREEMENT_TEMPLATES, type AgreementKind, type SignerScope } from '@coactos/client-core';
import { useOrg } from '../../../org-context';
import { useLoad } from '../../../use-load';
import { orgParam } from '../../../session';
import { Body, Button, Checkbox, ErrorText, Field, Screen, SectionTitle, Segmented, useTheme } from '../../../ui';
import { DraftWithAssistant, useDraft } from '../../../ai-drafts';

export default function NewAgreement() {
  const t = useTheme();
  const router = useRouter();
  const { circleId } = useLocalSearchParams<{ circleId?: string }>();
  const { session } = useOrg();
  const { data } = useLoad(async (s, tok) => ({
    circle: circleId ? await s.api.circle(tok, circleId) : null,
    members: peopleOnly((await s.api.members(tok)).members),
  }), [circleId]);
  const [kind, setKind] = useState<AgreementKind | 'blank'>('working_agreement');
  const [title, setTitle] = useState(AGREEMENT_TEMPLATES.find((x) => x.kind === 'working_agreement')!.title);
  const [content, setContent] = useState(AGREEMENT_TEMPLATES.find((x) => x.kind === 'working_agreement')!.content);
  const [scope, setScope] = useState<SignerScope>(circleId ? 'group' : 'org');
  const [people, setPeople] = useState<Set<string>>(new Set());
  const [threshold, setThreshold] = useState<'all' | 'majority'>('all');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useDraft('agreement', (o) => {
    setKind(o.kind === 'other' ? 'blank' : o.kind);
    if (o.title) setTitle(o.title);
    if (o.content) setContent(o.content);
  });
  const pick = (k: AgreementKind | 'blank') => {
    setKind(k);
    const tpl = AGREEMENT_TEMPLATES.find((x) => x.kind === k);
    setTitle(tpl?.title ?? '');
    setContent(tpl?.content ?? '');
  };
  const create = async () => {
    if (!session) return;
    setBusy(true);
    setError(null);
    try {
      const d = await session.api.createAgreement(await session.token(), {
        circleId: circleId || null, kind: kind === 'blank' ? 'other' : kind, title, content, signerScope: scope,
        threshold, ...(scope === 'people' ? { people: [...people] } : {}),
      });
      router.replace(`/org/${orgParam(session.instance)}/agreement/${d.agreement.id}` as never);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  return (
    <Screen title={data?.circle ? `Agreement for ${data.circle.circle.name}` : 'New agreement'} onBack={() => router.back()}>
      <DraftWithAssistant kind="agreement" context={{ circleId }} />
      <SectionTitle>Start from</SectionTitle>
      {[...AGREEMENT_TEMPLATES.map((x) => ({ k: x.kind as AgreementKind | 'blank', title: x.title, description: x.description })),
        { k: 'blank' as const, title: 'Blank', description: 'Write your own' }].map((x) => (
        <Pressable key={x.k} accessibilityRole="radio" aria-checked={kind === x.k} onPress={() => pick(x.k)}
          style={{ padding: 10, borderRadius: 8, borderWidth: 1, borderColor: kind === x.k ? t.accent : t.border, marginBottom: 10 }}>
          <Text style={{ color: kind === x.k ? t.accent : t.fg, fontWeight: '600' }}>{x.title}</Text>
          <Text style={{ color: t.muted, fontSize: 14 }}>{x.description}</Text>
        </Pressable>
      ))}
      <Field label="Title" value={title} onChangeText={setTitle} maxLength={200} />
      <Field label="Text" value={content} onChangeText={setContent} multiline maxLength={100000} />
      <Segmented label="Who signs it" value={scope} onChange={setScope}
        options={[...(circleId ? [['group', 'The group'] as [SignerScope, string]] : []), ['org', 'Everyone'], ['people', 'Chosen people']]} />
      {scope === 'people' ? (data?.members ?? []).map((p) => (
        <Checkbox key={p.did} label={p.displayName} checked={people.has(p.did)}
          onChange={(on) => { const n = new Set(people); if (on) n.add(p.did); else n.delete(p.did); setPeople(n); }} />
      )) : null}
      <Segmented label="It takes effect when" value={threshold} onChange={setThreshold} options={[['all', 'Everyone has signed'], ['majority', 'A majority has signed']]} />
      <Body muted>It starts as a draft you can edit. When you publish it, the text is frozen and people sign it on their phones. People who join later are asked to sign too.</Body>
      <ErrorText error={error} />
      <View style={{ marginBottom: 24 }}>
        <Button label="Create draft" onPress={create} busy={busy} disabled={!title.trim() || !content.trim() || (scope === 'people' && !people.size)} />
      </View>
    </Screen>
  );
}
