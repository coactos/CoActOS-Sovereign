/** One quick vote: cast (or change) your vote, and see the results once it closes. */
import { useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useLoad } from '../../../../use-load';
import { VOTE_STATUS, VOTE_TYPES } from '../../../../decision-words';
import { Badge, Body, Button, Card, Checkbox, ErrorText, Screen, SectionTitle, useTheme } from '../../../../ui';

export default function Vote() {
  const t = useTheme();
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id: string }>();
  const { data, error, act } = useLoad((s, tok) => s.api.vote(tok, id), [id]);
  const [multi, setMulti] = useState<string[]>([]);
  const [ranking, setRanking] = useState<string[]>([]);
  useEffect(() => {
    if (!data) return;
    const r = data.you.response;
    setMulti(Array.isArray(r) && data.vote.voteType === 'multi_select' ? (r as string[]) : []);
    setRanking(Array.isArray(r) && data.vote.voteType === 'ranked_choice' ? (r as string[]) : data.vote.options.map((o) => o.id));
  }, [data]);

  if (!data) return <Screen title="Vote" onBack={() => router.back()}><ErrorText error={error} /></Screen>;
  const { vote: v, you, results } = data;
  const label = (oid: string) => (oid === 'yes' ? 'Yes' : oid === 'no' ? 'No' : v.options.find((o) => o.id === oid)?.label ?? oid);
  const cast = (response: unknown) => void act((s, tok) => s.api.castVote(tok, id, response));
  const mine = you.response;
  const move = (i: number, by: number) => {
    const next = [...ranking];
    const [x] = next.splice(i, 1);
    next.splice(i + by, 0, x);
    setRanking(next);
  };

  return (
    <Screen title={v.title} onBack={() => router.back()}>
      <View style={{ flexDirection: 'row', marginBottom: 8 }}>
        <Badge label={VOTE_TYPES[v.voteType]} />
        <Badge label={VOTE_STATUS[v.status]} tone={v.status === 'passed' ? 'ok' : v.status === 'open' ? 'accent' : 'muted'} />
        {v.anonymous ? <Badge label="Anonymous" /> : null}
      </View>
      {v.description ? <Body>{v.description}</Body> : null}
      <ErrorText error={error} />

      {you.canVote ? (
        <Card>
          <Text style={{ color: t.fg, fontWeight: '600', marginBottom: 4 }}>{mine ? 'You can change your vote until it closes' : 'Your vote'}</Text>
          {v.voteType === 'yes_no' ? (
            <View style={{ flexDirection: 'row', gap: 12 }}>
              {['yes', 'no'].map((r) => <View key={r} style={{ flex: 1 }}><Button label={label(r)} kind={mine === r ? 'primary' : 'secondary'} onPress={() => cast(r)} /></View>)}
            </View>
          ) : null}
          {v.voteType === 'multiple_choice' ? v.options.map((o) => (
            <Button key={o.id} label={o.label} kind={mine === o.id ? 'primary' : 'secondary'} onPress={() => cast(o.id)} />
          )) : null}
          {v.voteType === 'multi_select' ? (
            <>
              {v.options.map((o) => (
                <Checkbox key={o.id} label={o.label} checked={multi.includes(o.id)} onChange={(on) => setMulti(on ? [...multi, o.id] : multi.filter((x) => x !== o.id))} />
              ))}
              <Button label="Vote" disabled={!multi.length} onPress={() => cast(multi)} />
            </>
          ) : null}
          {v.voteType === 'ranked_choice' ? (
            <>
              {ranking.map((oid, i) => (
                <View key={oid} style={{ flexDirection: 'row', alignItems: 'center', paddingVertical: 4 }}>
                  <Text style={{ color: t.fg, flex: 1 }}>{i + 1}. {label(oid)}</Text>
                  {i > 0 ? <Button label="↑" kind="link" onPress={() => move(i, -1)} /> : null}
                  {i < ranking.length - 1 ? <Button label="↓" kind="link" onPress={() => move(i, 1)} /> : null}
                </View>
              ))}
              <Button label="Vote with this ranking" onPress={() => cast(ranking)} />
            </>
          ) : null}
          {v.allowAbstain ? <Button label="Abstain" kind="link" onPress={() => cast('abstain')} /> : null}
        </Card>
      ) : null}

      {results ? (
        <Card>
          <Text style={{ color: t.fg, fontWeight: '600', marginBottom: 4 }}>
            {v.voteType === 'yes_no' ? (results.winner === 'yes' ? 'Passed' : results.winner === 'tie' ? 'Tied: did not pass' : 'Did not pass') : `Result: ${results.winner ? label(results.winner) : 'no clear winner'}`}
          </Text>
          {(v.voteType === 'yes_no' ? ['yes', 'no'] : v.options.map((o) => o.id)).map((k) => (
            <Text key={k} style={{ color: t.fg }}>{label(k)}: {results.counts[k] ?? 0}{v.voteType === 'ranked_choice' ? ' first choices' : ''}</Text>
          ))}
          {results.abstained ? <Text style={{ color: t.muted }}>Abstained: {results.abstained}</Text> : null}
          {results.rounds && results.rounds.length > 1 ? (
            <Text style={{ color: t.muted, fontSize: 13, marginTop: 4 }}>
              Instant runoff: {results.rounds.filter((r) => r.eliminated).map((r) => `${label(r.eliminated!)} eliminated`).join(', ')}.
            </Text>
          ) : null}
        </Card>
      ) : null}
      {data.ballots ? (
        <>
          <SectionTitle>Who voted what</SectionTitle>
          {data.ballots.map((b, i) => (
            <Text key={i} style={{ color: t.fg }}>{b.displayName}: {Array.isArray(b.response) ? (b.response as string[]).map(label).join(v.voteType === 'ranked_choice' ? ' > ' : ', ') : label(String(b.response))}</Text>
          ))}
        </>
      ) : null}

      <SectionTitle>Voters ({data.voters.filter((x) => x.voted).length} of {data.voters.length})</SectionTitle>
      {data.voters.map((x) => <Text key={x.did} style={{ color: x.voted ? t.fg : t.muted }}>{x.voted ? '✓' : '○'} {x.displayName}</Text>)}

      {you.isCreator && v.status === 'open' ? (
        <View style={{ flexDirection: 'row', gap: 16, marginTop: 12 }}>
          <Button label="Close now and count" kind="link" onPress={() => void act((s, tok) => s.api.closeVote(tok, id))} />
          <Button label="Cancel vote" kind="link" onPress={() => void act((s, tok) => s.api.closeVote(tok, id, true))} />
        </View>
      ) : null}
    </Screen>
  );
}
