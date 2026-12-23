/** Quick votes in the organization or one group. */
import { Pressable, Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useOrg } from '../../../org-context';
import { useLoad } from '../../../use-load';
import { orgParam } from '../../../session';
import { VOTE_STATUS, VOTE_TYPES } from '../../../decision-words';
import { Badge, Body, Button, ErrorText, Screen, SectionTitle, useTheme } from '../../../ui';

export default function Votes() {
  const t = useTheme();
  const router = useRouter();
  const { circleId } = useLocalSearchParams<{ circleId?: string }>();
  const { me } = useOrg();
  const { data, error, session } = useLoad((s, tok) => s.api.votes(tok, { circleId: circleId || undefined }), [circleId]);
  const base = session ? `/org/${orgParam(session.instance)}` : '';
  const votes = data?.votes ?? [];
  const open = votes.filter((v) => v.status === 'open');
  const closed = votes.filter((v) => v.status !== 'open');
  const row = (v: (typeof votes)[number]) => (
    <Pressable key={v.id} accessibilityRole="button" onPress={() => router.push(`${base}/vote/${v.id}` as never)}
      style={{ paddingVertical: 10, borderBottomWidth: 0.5, borderColor: t.border }}>
      <Text style={{ color: t.fg, fontSize: 16, fontWeight: '600' }}>{v.title}</Text>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', marginTop: 4, alignItems: 'center' }}>
        <Badge label={VOTE_TYPES[v.voteType]} />
        <Badge label={VOTE_STATUS[v.status]} tone={v.status === 'passed' ? 'ok' : v.status === 'open' ? 'accent' : 'muted'} />
        <Text style={{ color: t.muted, fontSize: 13 }}>
          {v.circleName && !circleId ? `${v.circleName} · ` : ''}{v.responses} of {v.voters} voted{v.status === 'open' && v.youCanVote ? (v.youVoted ? ' · you voted' : ' · waiting for you') : ''}
        </Text>
      </View>
    </Pressable>
  );
  return (
    <Screen title="Quick votes" onBack={() => router.back()}>
      <ErrorText error={error} />
      {circleId || me?.can['vote.start'] ? <Button label="Start a vote" onPress={() => router.push(`${base}/new-vote${circleId ? `?circleId=${circleId}` : ''}` as never)} /> : null}
      {data && !votes.length ? <Body muted style={{ marginTop: 12 }}>No votes yet.</Body> : null}
      {open.length ? <><SectionTitle>Open</SectionTitle>{open.map(row)}</> : null}
      {closed.length ? <><SectionTitle>Closed</SectionTitle>{closed.map(row)}</> : null}
    </Screen>
  );
}
