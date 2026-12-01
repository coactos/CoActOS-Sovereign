/** A Space's assets (D-34): documents and other artifacts, reference or pinned. */
import { useState } from 'react';
import { Text } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useLoad } from '../../../use-load';
import { Body, Button, Card, ErrorText, Field, Screen, SectionTitle, useTheme } from '../../../ui';

export default function Assets() {
  const t = useTheme();
  const router = useRouter();
  const { circleId } = useLocalSearchParams<{ circleId?: string }>();
  const { data, error, act } = useLoad(
    (s, tok) => (circleId ? s.api.spaceAssets(tok, circleId) : Promise.resolve({ assets: [] })),
    [circleId],
  );
  const [name, setName] = useState('');
  const [ref, setRef] = useState('');
  const [digest, setDigest] = useState('');

  const add = () => act((s, tok) => {
    const d = digest.trim();
    const r = ref.trim();
    return s.api.createSpaceAsset(tok, circleId!, {
      name: name.trim(), kind: /^https?:/i.test(r) ? 'external' : 'file', contentRef: r,
      ...(d ? { contentDigest: d } : {}),
    });
  }).then((ok) => { if (ok) { setName(''); setRef(''); setDigest(''); } return ok; });

  return (
    <Screen title="Assets" onBack={() => router.back()}>
      <ErrorText error={error} />
      <Body muted>Documents and other things your Space keeps: created here (pinned to a digest) or linked from another app (a live reference).</Body>
      <Field label="Name" value={name} onChangeText={setName} placeholder="Team charter" />
      <Field label="Where it lives (a link or file path)" value={ref} onChangeText={setRef} autoCapitalize="none" autoCorrect={false} />
      <Field label="Content digest (optional — pins the content)" value={digest} onChangeText={setDigest} autoCapitalize="none" autoCorrect={false} placeholder="sha256:…" />
      <Button label="Add asset" onPress={add} disabled={!name.trim() || !ref.trim()} />
      <SectionTitle>Assets</SectionTitle>
      {!data?.assets.length ? <Body muted>Nothing here yet.</Body> : null}
      {data?.assets.map((a) => (
        <Card key={a.id}>
          <Text style={{ color: t.fg, fontSize: 16, fontWeight: '600' }}>{a.name}</Text>
          <Text style={{ color: t.muted, fontSize: 12 }} selectable>{a.kind} · {a.contentRef}</Text>
          <Text style={{ color: t.muted, fontSize: 12 }}>version {a.version} · {a.binding === 'pinned' ? 'pinned to a digest' : 'a live reference'}{a.mime ? ` · ${a.mime}` : ''}</Text>
        </Card>
      ))}
    </Screen>
  );
}
