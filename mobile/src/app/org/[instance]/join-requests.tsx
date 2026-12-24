/** Applications to join: pending requests an admin accepts, declines, or meets first. */
import { Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useLoad } from '../../../use-load';
import { Actions, Body, Button, Card, ErrorText, Screen, useTheme } from '../../../ui';

export default function JoinRequests() {
  const t = useTheme();
  const router = useRouter();
  const requests = useLoad((s, tok) => s.api.orgJoinRequests(tok).catch(() => ({ requests: [] })), []);
  const list = requests.data?.requests ?? [];

  return (
    <Screen title="Applications to join" onBack={() => router.back()}>
      <ErrorText error={requests.error} />
      {requests.data && !list.length ? <Body muted>No pending applications right now.</Body> : null}
      {list.map((r) => (
        <Card key={r.id}>
          <Text style={{ color: t.fg, fontSize: 16, fontWeight: '600' }}>{r.requesterName}</Text>
          {r.message ? <Body muted style={{ fontSize: 14 }}>{r.message}</Body> : null}
          {r.meetingRequested ? <Body muted style={{ fontSize: 14 }}>Meeting requested</Body> : null}
          <Actions>
            <Button label="Accept" onPress={() => void requests.act((s, tok) => s.api.acceptJoinRequest(tok, r.id))} />
            <Button label="Request a meeting" kind="secondary" onPress={() => void requests.act((s, tok) => s.api.requestJoinMeeting(tok, r.id))} />
            <Button label="Decline" kind="ghost" onPress={() => void requests.act((s, tok) => s.api.declineJoinRequest(tok, r.id))} />
          </Actions>
        </Card>
      ))}
    </Screen>
  );
}
