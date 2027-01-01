/** One person in Connections: how you know them, and ending a connection. */
import { useCallback, useState } from 'react';
import { View } from 'react-native';
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { connections, type Relationship } from '../../connections';
import { howMet } from '../../connection-words';
import { useBack } from '../../go-back';
import { knownThroughSpaces, type SpacePeer } from '../../people-known';
import { IS_WEB } from '../../session';
import { Actions, Body, Button, Card, CardTitle, ErrorText, Identifier, Note, Screen } from '../../ui';

export default function MyConnection() {
  const router = useRouter();
  const back = useBack('/connections');
  const { did } = useLocalSearchParams<{ did: string }>();
  const [met, setMet] = useState<Relationship | null>(null);
  const [peer, setPeer] = useState<SpacePeer | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [ending, setEnding] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useFocusEffect(useCallback(() => {
    if (IS_WEB) return;
    void (async () => {
      try {
        const list = await connections.list();
        const found = list.find((p) => p.remoteDid === did) ?? null;
        setMet(found);
        setPeer(found ? null : (await knownThroughSpaces(list)).find((p) => p.did === did) ?? null);
      } catch (e) { setError((e as Error).message); } finally { setLoaded(true); }
    })();
  }, [did]));

  const end = async () => {
    setBusy(true); setError(null);
    try { await connections.disconnect(did); back(); } catch (e) { setError((e as Error).message); setBusy(false); }
  };

  if (IS_WEB) return <Screen title="Connection" onBack={back}><Body>Your connections are on your phone. Open them in the CoActOS app.</Body></Screen>;
  const name = met ? met.remoteName || 'Someone without a name' : peer?.name ?? 'Connection';
  return (
    <Screen title={name} onBack={back}>
      <ErrorText error={error} />
      {loaded && !met && !peer && !error ? <Body>This person is not in your connections any more.</Body> : null}
      {met ? (
        <Card>
          <CardTitle>{howMet(met)}</CardTitle>
          <Note>{`Since ${new Date(met.establishedAt * 1000).toLocaleDateString()}`}</Note>
          <Body style={{ marginTop: 10, marginBottom: 0 }}>{met.verified ? 'You each signed that you know the other.' : met.method === 'relayed' ? 'Their signature is still on its way. It arrives once they open the app.' : 'One of the two signatures is still missing. Connect again to complete it.'}</Body>
        </Card>
      ) : null}
      {peer ? (
        <>
          <Card>
            <CardTitle>You haven’t met in person yet</CardTitle>
            <Body style={{ marginTop: 6, marginBottom: 0 }}>{`You know each other through ${peer.spaces.join(', ')}. When you meet, connect in person to confirm it yourselves.`}</Body>
          </Card>
          <Button label="Connect in person" onPress={() => router.push('/connect-in-person' as never)} />
        </>
      ) : null}
      {met || peer ? <Card><CardTitle>Their identity</CardTitle><Identifier value={did} /></Card> : null}
      {met ? (
        <View style={{ marginTop: 24 }}>
          {ending ? (
            <>
              <Body>{`Your proof that you know ${name} is deleted from this phone. They keep theirs until they end it too. You can connect again later.`}</Body>
              <Actions even>
                <Button label="Disconnect" kind="danger" busy={busy} onPress={() => void end()} />
                <Button label="Stay connected" kind="secondary" disabled={busy} onPress={() => setEnding(false)} />
              </Actions>
            </>
          ) : <Button label="End this connection" kind="link" onPress={() => setEnding(true)} />}
        </View>
      ) : null}
    </Screen>
  );
}
