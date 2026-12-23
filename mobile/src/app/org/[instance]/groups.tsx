/** Teams and projects inside a Space (reached with `?circleId=` — the Space's circle). */
import type { ReactElement } from 'react';
import { View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import type { CircleSummary } from '@coactos/client-core';
import { useOrg } from '../../../org-context';
import { useLoad } from '../../../use-load';
import { orgParam } from '../../../session';
import { Body, Button, ErrorText, Row, Screen, SectionTitle, useTheme } from '../../../ui';
import { GroupsIcon } from '../../../icons';

export default function Groups() {
  const t = useTheme();
  const router = useRouter();
  const { circleId } = useLocalSearchParams<{ circleId?: string }>();
  const { me } = useOrg();
  const { data, error, session } = useLoad(async (s, tok) => {
    const [list, here] = await Promise.all([s.api.circles(tok), circleId ? s.api.circle(tok, circleId) : Promise.resolve(null)]);
    return { ...list, here };
  }, [circleId]);
  const base = session ? `/org/${orgParam(session.instance)}` : '';
  const circles = data?.circles ?? [];
  const byParent = (id: string | null) => circles.filter((c) => c.parentId === id);
  // A group whose parent this person cannot see stands on its own.
  const roots = circleId ? byParent(circleId) : circles.filter((c) => !circles.some((p) => p.id === c.parentId));
  // Inside a Space, the Space's own rules say who may add to it.
  const canCreate = circleId ? data?.here?.can['group.create'] : me?.can['group.create'];

  const subtitle = (c: CircleSummary) =>
    `${c.kind === 'team' ? 'Team' : 'Project'} · ${c.formality}${c.kind === 'project' ? ` · ${c.status.replace('_', ' ')}` : ''} · ${c.memberCount} member${c.memberCount === 1 ? '' : 's'}`;

  const row = (c: CircleSummary, depth: number): ReactElement => (
    <View key={c.id}>
      <View style={{ marginLeft: depth * 16 }}>
        <Row title={c.name} subtitle={subtitle(c)} icon={<GroupsIcon color={t.fg} size={20} />}
          onPress={() => router.push(`${base}/group/${c.id}` as never)} />
      </View>
      {byParent(c.id).map((child) => row(child, depth + 1))}
    </View>
  );

  return (
    <Screen title="Teams & projects" onBack={() => router.back()}>
      <ErrorText error={error} />
      <Body muted>Teams and projects live inside a Space. Create one below to organize this Space's work.</Body>
      {canCreate ? (
        <Button label="New team or project"
          onPress={() => router.push(`${base}/new-group${circleId ? `?parentId=${encodeURIComponent(circleId)}` : ''}` as never)} />
      ) : null}
      <SectionTitle>{circleId ? 'In this Space' : 'All groups'}</SectionTitle>
      {data && !roots.length ? <Body muted>No teams or projects yet.</Body> : null}
      {roots.map((c) => row(c, 0))}
    </Screen>
  );
}
