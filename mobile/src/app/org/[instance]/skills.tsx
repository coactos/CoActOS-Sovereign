/** A Space's skills (D-34): its vocabulary and who holds each at what mastery. */
import { useState } from 'react';
import { Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useLoad } from '../../../use-load';
import { Body, Button, Card, ErrorText, Field, Screen, SectionTitle, useTheme } from '../../../ui';

export default function Skills() {
  const t = useTheme();
  const router = useRouter();
  const { circleId } = useLocalSearchParams<{ circleId?: string }>();
  const { data, error, act } = useLoad(
    (s, tok) => (circleId ? s.api.spaceSkills(tok, circleId) : Promise.resolve({ skills: [] })),
    [circleId],
  );
  const [name, setName] = useState('');
  const [category, setCategory] = useState('');

  const add = () => act((s, tok) => s.api.createSpaceSkill(tok, circleId!, {
    name: name.trim(), ...(category.trim() ? { category: category.trim() } : {}),
  })).then((ok) => { if (ok) { setName(''); setCategory(''); } return ok; });

  return (
    <Screen title="Skills" onBack={() => router.back()}>
      <ErrorText error={error} />
      <Field label="New skill" value={name} onChangeText={setName} placeholder="Facilitation" />
      <Field label="Category (optional)" value={category} onChangeText={setCategory} placeholder="governance" />
      <Button label="Add skill" onPress={add} disabled={!name.trim()} />
      <SectionTitle>Skills</SectionTitle>
      {!data?.skills.length ? <Body muted>None yet.</Body> : null}
      {data?.skills.map((s) => (
        <Card key={s.id}>
          <Text style={{ color: t.fg, fontSize: 16, fontWeight: '600' }}>{s.name}{s.category ? ` · ${s.category}` : ''}</Text>
          {s.description ? <Text style={{ color: t.muted, fontSize: 13 }}>{s.description}</Text> : null}
          {s.members.length ? (
            <View style={{ marginTop: 6 }}>
              {s.members.map((m) => (
                <Text key={m.identityUuid} style={{ color: t.muted, fontSize: 13 }}>{m.displayName} · {m.mastery}</Text>
              ))}
            </View>
          ) : <Body muted style={{ fontSize: 12 }}>No one has recorded this skill yet.</Body>}
        </Card>
      ))}
    </Screen>
  );
}
