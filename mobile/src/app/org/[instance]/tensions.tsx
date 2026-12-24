/** Tensions: gaps people sense between how things are and how they could be. */
import { Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useOrg } from '../../../org-context';
import { useLoad } from '../../../use-load';
import { orgParam } from '../../../session';
import { TENSION_KINDS, TENSION_STATUS } from '../../../decision-words';
import { EmptyState, ListItem, Badge, Body, Button, ErrorText, Screen, useTheme } from '../../../ui';

export default function Tensions() {
  const t = useTheme();
  const router = useRouter();
  const { circleId } = useLocalSearchParams<{ circleId?: string }>();
  const { me } = useOrg();
  const { data, error, session } = useLoad((s, tok) => s.api.tensions(tok, { circleId: circleId || undefined, includeClosed: true }), [circleId]);
  const base = session ? `/org/${orgParam(session.instance)}` : '';
  const list = data?.tensions ?? [];
  return (
    <Screen title="Tensions" onBack={() => router.back()}>
      <ErrorText error={error} />
      <Body muted>A tension is a gap you sense between how things are and how they could be. Raise it; it can become a proposal.</Body>
      {circleId || me?.can['tension.raise'] ? <Button label="Raise a tension" onPress={() => router.push(`${base}/new-tension${circleId ? `?circleId=${circleId}` : ''}` as never)} /> : null}
      {data && !list.length ? <EmptyState title="No tensions raised" /> : null}
      {list.map((x) => (
        <ListItem key={x.id} dim={x.status === 'archived' || x.status === 'resolved'} onPress={() => router.push(`${base}/tension/${x.id}` as never)}>
          <Text style={{ color: t.fg, fontSize: 16, fontWeight: '600' }}>{x.title}</Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', marginTop: 4, alignItems: 'center' }}>
            <Badge label={TENSION_KINDS[x.kind] ?? x.kind} />
            <Badge label={TENSION_STATUS[x.status]} tone={x.status === 'open' ? 'accent' : x.status === 'resolved' ? 'ok' : 'muted'} />
            {x.visibility === 'private' ? <Badge label="Private" /> : null}
            <Text style={{ color: t.muted, fontSize: 14 }}>{x.circleName && !circleId ? `${x.circleName} · ` : ''}{x.raisedBy}</Text>
          </View>
        </ListItem>
      ))}
    </Screen>
  );
}
