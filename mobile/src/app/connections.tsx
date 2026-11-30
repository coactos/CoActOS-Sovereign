/** Connections (P5): your OOBI, connecting by OOBI, and the relationships you hold. */
import { useCallback, useState } from 'react';
import { Text, View } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { Body, Button, Card, ErrorText, Field, Screen, SectionTitle, shortDid, useTheme } from '../ui';
import { TopTabs } from '../tabs';
import { connections, type Relationship } from '../connections';

export default function Connections() {
  const t = useTheme();
  const [oobi, setOobi] = useState<string | null>(null);
  const [peers, setPeers] = useState<Relationship[]>([]);
  const [peerOobi, setPeerOobi] = useState('');
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const reload = useCallback(() => {
    void (async () => {
      try {
        setOobi((await connections.myOobi()).oobi);
        setPeers(await connections.list());
      } catch (e) { setError((e as Error).message); }
    })();
  }, []);
  useFocusEffect(reload);

  const connect = async () => {
    setBusy(true); setError(null); setMessage(null);
    try {
      const r = await connections.connect(peerOobi.trim());
      setMessage(r.message); setPeerOobi(''); reload();
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };

  const disconnect = async (p: Relationship) => {
    setError(null);
    try { await connections.disconnect(p.remoteDid); reload(); }
    catch (e) { setError((e as Error).message); }
  };

  return (
    <Screen title="Connections">
      <TopTabs active="connections" />
      <ErrorText error={error} />

      <SectionTitle>Your OOBI</SectionTitle>
      <Body muted>Share this with someone so they can connect to you. A connection is a standard credential (a VRC) that works with every app on the stack.</Body>
      {oobi
        ? <Card><Text selectable style={{ color: t.fg, fontSize: 12 }}>{oobi}</Text></Card>
        : <Body muted>No OOBI yet — open the device agent first.</Body>}

      <SectionTitle>Connect</SectionTitle>
      <Field label="Their OOBI" value={peerOobi} onChangeText={setPeerOobi} autoCapitalize="none" autoCorrect={false} multiline />
      <Button label="Connect" onPress={connect} busy={busy} disabled={!peerOobi.trim()} />
      {message ? <Body muted>{message}</Body> : null}

      <SectionTitle>Your connections</SectionTitle>
      {peers.length === 0 ? <Body muted>No connections yet.</Body> : null}
      {peers.map((p) => (
        <Card key={p.remoteDid}>
          <Text style={{ color: t.fg, fontSize: 16, fontWeight: '600' }}>{p.remoteName ?? shortDid(p.remoteDid)}</Text>
          <Text style={{ color: t.muted, fontSize: 12 }}>
            {p.status}{p.direction ? ` · ${p.direction}` : ''}{p.personhoodStatus ? ` · ${p.personhoodStatus}` : ''}
          </Text>
          <Text style={{ color: t.muted, fontSize: 11, marginTop: 2 }} selectable>{shortDid(p.remoteDid)}</Text>
          <View style={{ flexDirection: 'row', marginTop: 8 }}>
            <Button label="Disconnect" kind="link" onPress={() => disconnect(p)} />
          </View>
        </Card>
      ))}
      <Body muted style={{ marginTop: 12, fontSize: 13 }}>
        A connection can be direct or through a Space you share; Space-scoped connections arrive with Spaces (P6).
      </Body>
    </Screen>
  );
}
