/** A Space's skills (D-34): what its members can do, and what it needs. Levels are each person's own. */
import { useState } from 'react';
import { Text } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { SKILL_LEVEL_LABELS } from '@coactos/client-core';
import { useLoad } from '../../../use-load';
import { IS_WEB } from '../../../session';
import { Badge, Body, Button, Card, ErrorText, Field, Screen, SectionTitle, useTheme } from '../../../ui';

export default function Skills() {
  const t = useTheme();
  const router = useRouter();
  const { circleId } = useLocalSearchParams<{ circleId?: string }>();
  const { data, error, act } = useLoad(async (s, tok) => (circleId ? s.api.spaceSkills(tok, circleId) : null), [circleId]);
  const [name, setName] = useState('');
  const [category, setCategory] = useState('');

  const add = () => act((s, tok) => s.api.createSpaceSkill(tok, circleId!, {
    name: name.trim(), ...(category.trim() ? { category: category.trim() } : {}),
  })).then((ok) => { if (ok) { setName(''); setCategory(''); } });

  return (
    <Screen title="Skills" onBack={() => router.back()}>
      <ErrorText error={error} />
      <Body muted>
        {IS_WEB
          ? 'Members’ skills come from their own Personal Space. Record yours there, on your phone.'
          : 'Members’ skills come from their own Personal Space. Record yours there.'}
      </Body>
      {IS_WEB ? null : <Button label="My skills" kind="secondary" onPress={() => router.push('/personal')} />}
      {data && !data.skills.length ? <Body muted>None yet.</Body> : null}
      {data?.skills.map((s) => (
        <Card key={s.key}>
          <Text style={{ color: t.fg, fontSize: 16, fontWeight: '600' }}>{s.name}{s.category ? ` · ${s.category}` : ''}</Text>
          {s.needed ? <Badge label="Needed here" tone="accent" /> : null}
          {s.description ? <Text style={{ color: t.muted, fontSize: 13 }}>{s.description}</Text> : null}
          {s.members.map((m) => (
            <Text key={m.identityUuid} style={{ color: t.muted, fontSize: 13, marginTop: 4 }}>
              {m.displayName} · {SKILL_LEVEL_LABELS[m.mastery]}{m.description ? ` · ${m.description}` : ''}
            </Text>
          ))}
          {s.members.length ? null : <Body muted style={{ fontSize: 12 }}>No member has this skill yet.</Body>}
        </Card>
      ))}
      {data?.canEdit ? (
        <>
          <SectionTitle>List a skill this Space needs</SectionTitle>
          <Field label="Skill" value={name} onChangeText={setName} placeholder="Facilitation" />
          <Field label="Category (optional)" value={category} onChangeText={setCategory} placeholder="governance" />
          <Button label="Add to the list" onPress={add} disabled={!name.trim()} />
        </>
      ) : null}
    </Screen>
  );
}
