/**
 * With `?circleId=`, a Space's skills (D-34): what its members can do, and what it needs;
 * levels are each person's own. Without it, the person's own skills in this organization.
 */
import { useState } from 'react';
import { Text } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { SKILL_LEVEL_LABELS } from '@coactos/client-core';
import { useLoad } from '../../../use-load';
import { IS_WEB, orgParam } from '../../../session';
import { OrgSkills } from '../../../skills-section';
import { Badge, Body, Button, Card, ErrorText, Field, Screen, SectionTitle, useTheme } from '../../../ui';

export default function Skills() {
  const router = useRouter();
  const { circleId } = useLocalSearchParams<{ circleId?: string }>();
  if (circleId) return <SpaceSkills circleId={circleId} />;
  return <Screen title="My skills" onBack={() => router.back()}><OrgSkills /></Screen>;
}

function SpaceSkills({ circleId }: { circleId: string }) {
  const t = useTheme();
  const router = useRouter();
  const { data, error, act, session } = useLoad((s, tok) => s.api.spaceSkills(tok, circleId), [circleId]);
  const [name, setName] = useState('');
  const [category, setCategory] = useState('');

  const add = () => act((s, tok) => s.api.createSpaceSkill(tok, circleId, {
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
      <Button label="My skills" kind="secondary" onPress={() => session && router.push(`/org/${orgParam(session.instance)}/skills` as never)} />
      {data && !data.skills.length ? <Body muted>None yet.</Body> : null}
      {data?.skills.map((s) => (
        <Card key={s.key}>
          <Text style={{ color: t.fg, fontSize: 16, fontWeight: '600' }}>{s.name}{s.category ? ` · ${s.category}` : ''}</Text>
          {s.needed ? <Badge label="Needed here" tone="accent" /> : null}
          {s.description ? <Text style={{ color: t.muted, fontSize: 14 }}>{s.description}</Text> : null}
          {s.members.map((m) => (
            <Text key={m.identityUuid} style={{ color: t.muted, fontSize: 14, marginTop: 4 }}>
              {m.displayName} · {SKILL_LEVEL_LABELS[m.mastery]}{m.description ? ` · ${m.description}` : ''}
            </Text>
          ))}
          {s.members.length ? null : <Body muted style={{ fontSize: 14 }}>No member has this skill yet.</Body>}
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
