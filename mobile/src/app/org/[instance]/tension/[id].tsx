/** One tension: what it is, and turning it into a proposal or closing it. */
import { Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useLoad } from '../../../../use-load';
import { orgParam } from '../../../../session';
import { TENSION_KINDS, TENSION_STATUS } from '../../../../decision-words';
import { Badge, Body, Button, ErrorText, Screen, useTheme } from '../../../../ui';

export default function Tension() {
  const t = useTheme();
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id: string }>();
  const { data, error, act, session } = useLoad((s, tok) => s.api.tension(tok, id), [id]);
  const base = session ? `/org/${orgParam(session.instance)}` : '';
  if (!data) return <Screen title="Tension" onBack={() => router.back()}><ErrorText error={error} /></Screen>;
  const { tension: x, you } = data;
  return (
    <Screen title={x.title} onBack={() => router.back()}>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', marginBottom: 8 }}>
        <Badge label={TENSION_KINDS[x.kind] ?? x.kind} />
        <Badge label={TENSION_STATUS[x.status]} tone={x.status === 'open' ? 'accent' : x.status === 'resolved' ? 'ok' : 'muted'} />
        {x.visibility === 'private' ? <Badge label={`Private: you and ${x.about ?? x.raisedBy}`} /> : null}
        {x.circleName ? <Badge label={x.circleName} /> : null}
      </View>
      <Text style={{ color: t.muted, fontSize: 13, marginBottom: 8 }}>Raised by {x.raisedBy} on {new Date(x.createdAt).toLocaleDateString()}{x.about ? ` · about ${x.about}` : ''}</Text>
      {x.description ? <Body>{x.description}</Body> : null}
      <ErrorText error={error} />
      {x.decisionId ? <Button label="Open the decision about it" kind="secondary" onPress={() => router.push(`${base}/decision/${x.decisionId}` as never)} /> : null}
      {x.status === 'open' ? (
        <Button label="Turn it into a proposal" onPress={() => router.push(`${base}/new-decision?tensionId=${x.id}${x.circleId ? `&circleId=${x.circleId}` : ''}` as never)} />
      ) : null}
      {you.canManage && x.status === 'open' ? (
        <View style={{ flexDirection: 'row', gap: 16 }}>
          <Button label="Mark resolved" kind="link" onPress={() => void act((s, tok) => s.api.updateTension(tok, id, { status: 'resolved' }))} />
          <Button label="Archive" kind="link" onPress={() => void act((s, tok) => s.api.updateTension(tok, id, { status: 'archived' }))} />
        </View>
      ) : null}
      {you.canManage && (x.status === 'resolved' || x.status === 'archived') ? (
        <Button label="Reopen" kind="link" onPress={() => void act((s, tok) => s.api.updateTension(tok, id, { status: 'open' }))} />
      ) : null}
    </Screen>
  );
}
