/** Teams and projects in this organization. */
import type { ReactElement } from 'react';
import { Pressable, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import type { CircleSummary } from '@coactos/client-core';
import { useOrg } from '../../../org-context';
import { useLoad } from '../../../use-load';
import { orgParam } from '../../../session';
import { Badge, Body, Button, ErrorText, Screen, SectionTitle, useTheme } from '../../../ui';

export default function Groups() {
  const t = useTheme();
  const router = useRouter();
  const { me } = useOrg();
  const { data, error, session } = useLoad((s, tok) => s.api.circles(tok), []);
  const base = session ? `/org/${orgParam(session.instance)}` : '';
  const circles = data?.circles ?? [];
  const byParent = (id: string | null) => circles.filter((c) => c.parentId === id);

  const row = (c: CircleSummary, depth: number): ReactElement => (
    <View key={c.id}>
      <Pressable
        accessibilityRole="button"
        onPress={() => router.push(`${base}/group/${c.id}` as never)}
        style={{ paddingVertical: 12, paddingLeft: depth * 20, borderBottomWidth: 0.5, borderColor: t.border }}
      >
        <Text style={{ color: t.fg, fontSize: 16, fontWeight: '600' }}>{c.name}</Text>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', marginTop: 4 }}>
          <Badge label={c.kind === 'team' ? 'Team' : 'Project'} />
          <Badge label={c.formality === 'formal' ? 'Formal' : 'Informal'} tone={c.formality === 'formal' ? 'accent' : 'muted'} />
          {c.kind === 'project' ? <Badge label={c.status.replace('_', ' ')} /> : null}
          <Text style={{ color: t.muted, fontSize: 13 }}>{c.memberCount} {c.memberCount === 1 ? 'member' : 'members'}{c.youAreMember ? ' · you’re in it' : ''}</Text>
        </View>
      </Pressable>
      {byParent(c.id).map((child) => row(child, depth + 1))}
    </View>
  );

  return (
    <Screen title="Teams & projects" onBack={() => router.back()}>
      <ErrorText error={error} />
      {me?.can['group.create'] ? <Button label="New team or project" onPress={() => router.push(`${base}/new-group` as never)} /> : null}
      <SectionTitle>All groups</SectionTitle>
      {data && !circles.length ? <Body muted>No teams or projects yet.</Body> : null}
      {byParent(null).map((c) => row(c, 0))}
    </Screen>
  );
}
