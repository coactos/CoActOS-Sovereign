/**
 * Connect to a member of this organization over the instance (the "relayed"
 * ceremony — no scanning). Initiators pick a member to ask; responders see
 * requests waiting for their answer.
 */
import { peopleOnly } from '@coactos/client-core';
import { useCallback, useRef, useState } from 'react';
import { Text, View } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import { useOrg } from '../../../org-context';
import { RelayCeremony } from '../../../relay-ceremony';
import { realRelayCrypto, realRelayTransport } from '../../../relay-ceremony-real';
import { Body, Button, Card, ErrorText, Screen, SectionTitle, shortDid, useTheme } from '../../../ui';

export default function ConnectMember() {
  const t = useTheme();
  const router = useRouter();
  const { session } = useOrg();
  const [members, setMembers] = useState<Array<{ did: string; displayName: string; isOrgAdmin: boolean }>>([]);
  const [pending, setPending] = useState<Array<{ id: string; peerName: string }>>([]);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const meDid = useRef<string | null>(null);

  const load = useCallback(() => {
    void (async () => {
      if (!session) return;
      try {
        const token = await session.token();
        const me = await session.api.me(token);
        meDid.current = me.did;
        const [m, p] = await Promise.all([session.api.members(token), session.api.pendingConnections(token)]);
        setMembers(peopleOnly(m.members).filter((x) => x.did !== me.did));
        setPending(p.sessions.map((s) => ({ id: s.id, peerName: s.peer?.displayName ?? shortDid(s.peer?.did ?? '') })));
      } catch (e) { setError((e as Error).message); }
    })();
  }, [session]);
  useFocusEffect(load);

  const initiate = async (did: string) => {
    if (!session) return;
    setBusy(true); setError(null); setMessage(null);
    try {
      const token = await session.token();
      const c = new RelayCeremony('initiator', realRelayTransport(session.api, token), realRelayCrypto);
      await c.initiate(did);
      await c.sendRequest();
      setMessage('Request sent — they will see it in this organization.');
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  };

  const accept = async (id: string) => {
    if (!session) return;
    setBusy(true); setError(null); setMessage(null);
    try {
      const token = await session.token();
      const c = new RelayCeremony('responder', realRelayTransport(session.api, token), realRelayCrypto);
      await c.join(id);
      await c.sendAccept();
      await c.complete();
      await c.claimPeerVrc();
      setMessage('You are connected.');
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  };

  return (
    <Screen title="Connect to a member" onBack={() => router.back()}>
      <Body muted>Connect without meeting, over this organization. The request is relayed by the instance; you each sign that you know the other.</Body>
      <ErrorText error={error} />
      {message ? <Card><Body style={{ fontWeight: '600' }}>{message}</Body></Card> : null}

      <SectionTitle>Requests waiting for you</SectionTitle>
      {pending.length === 0 ? <Body muted>None.</Body> : null}
      {pending.map((p) => (
        <Card key={p.id}>
          <Text style={{ color: t.fg, fontWeight: '600' }}>{p.peerName}</Text>
          <Button label="Accept" kind="secondary" onPress={() => void accept(p.id)} busy={busy} />
        </Card>
      ))}

      <SectionTitle>Members of this organization</SectionTitle>
      {members.length === 0 ? <Body muted>No other members yet.</Body> : null}
      {members.map((m) => (
        <Card key={m.did}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
            <View style={{ flexShrink: 1 }}>
              <Text style={{ color: t.fg, fontWeight: '600' }}>{m.displayName}{m.isOrgAdmin ? ' · admin' : ''}</Text>
              <Text style={{ color: t.muted, fontSize: 14 }} selectable>{shortDid(m.did)}</Text>
            </View>
            <Button label="Connect" kind="secondary" onPress={() => void initiate(m.did)} busy={busy} />
          </View>
        </Card>
      ))}
    </Screen>
  );
}