/**
 * Connections (P5): the people you trust.
 *
 * A connection is made **in person**: the two of you meet and scan each other's code — the
 * exchange is what proves you are two humans who have actually met, and that mutual ceremony
 * is a VRC. People you share a Space with are also people you can work with *through* the
 * Space, but until you meet them face to face and exchange codes they are not a VRC: the
 * Space's own verification stands in for the meeting.
 */
import { useCallback, useState } from 'react';
import { Text, View } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import { browserClient, IS_WEB } from '../session';
import { Body, Button, Card, ErrorText, SectionTitle, shortDid, useTheme } from '../ui';
import { ProfileIcon } from '../icons';
import { TabScreen } from '../tabs';
import { connections, type Relationship } from '../connections';
import { spaces } from '../spaces';
import { profile } from '../profile';

/** Someone trusted through a shared Space, rather than by a face-to-face exchange. */
interface SpacePeer { did: string; name: string; spaceName: string }

export default function Connections() {
  const t = useTheme();
  const [peers, setPeers] = useState<Relationship[]>([]);
  const [spacePeers, setSpacePeers] = useState<SpacePeer[]>([]);
  const [error, setError] = useState<string | null>(null);
  const router = useRouter();

  const reload = useCallback(() => {
    void (async () => {
      if (IS_WEB) return; // connections are on the phone
      try {
        const me = await profile.identity();
        const list = await connections.list();
        setPeers(list);
        // People you share a Space with (but have not met in person): trusted through the Space.
        const seen = new Set<string>([me?.did ?? '', ...list.map((p) => p.remoteDid)]);
        const gathered: SpacePeer[] = [];
        for (const sp of await spaces.list()) {
          if (!sp.did) continue;
          try {
            const detail = await spaces.detail(sp.did);
            for (const m of detail.members) {
              if (!m.did || seen.has(m.did)) continue;
              seen.add(m.did);
              gathered.push({ did: m.did, name: m.name, spaceName: sp.name });
            }
          } catch { /* a Space we cannot read contributes nothing here */ }
        }
        setSpacePeers(gathered);
      } catch (e) { setError((e as Error).message); }
    })();
  }, []);
  useFocusEffect(reload);

  // Connections stay on the phone; a linked browser can only show what an earlier app copied here.
  if (IS_WEB) return <WebConnections />;

  const disconnect = async (p: Relationship) => {
    setError(null);
    try { await connections.disconnect(p.remoteDid); reload(); }
    catch (e) { setError((e as Error).message); }
  };

  return (
    <TabScreen active="connections" title="Connections">
      <ErrorText error={error} />

      <SectionTitle>Connect in person</SectionTitle>
      <Body muted>
        Two people become connections by meeting and exchanging identity codes, then each signing that they know the
        other — an offline VRC. No network and no organization is involved.
      </Body>
      <Button label="Connect in person" icon={<ProfileIcon color={t.onAccent} size={18} />} onPress={() => router.push('/connect-in-person' as never)} />

      <SectionTitle>Your connections</SectionTitle>
      {peers.length === 0 && spacePeers.length === 0 ? <Body muted>No connections yet — meet someone and exchange codes.</Body> : null}

      {peers.length > 0 ? <Body muted style={{ fontWeight: '600', marginBottom: 4 }}>Met in person</Body> : null}
      {peers.map((p) => (
        <Card key={p.remoteDid}>
          <View style={{ flexDirection: 'row', alignItems: 'center', marginBottom: 4 }}>
            <ProfileIcon color={t.accent} size={18} />
            <Text style={{ color: t.fg, fontSize: 16, fontWeight: '600', marginLeft: 8 }}>{p.remoteName ?? shortDid(p.remoteDid)}</Text>
          </View>
          <Text style={{ color: t.muted, fontSize: 12 }}>
            {p.verified ? 'Verified' : 'Pending to verify'}{p.method ? ` · met ${p.method === 'relayed' ? 'through an organization' : 'in person'}` : ''}
          </Text>
          <Text style={{ color: t.muted, fontSize: 11, marginTop: 2 }} selectable>{shortDid(p.remoteDid)}</Text>
          <View style={{ flexDirection: 'row', marginTop: 8 }}>
            <Button label="Disconnect" kind="link" onPress={() => void disconnect(p)} />
          </View>
        </Card>
      ))}

      {spacePeers.length > 0 ? <Body muted style={{ fontWeight: '600', marginBottom: 4 }}>Through a Space (not yet met in person)</Body> : null}
      {spacePeers.map((p) => (
        <Card key={p.did}>
          <View style={{ flexDirection: 'row', alignItems: 'center', marginBottom: 4 }}>
            <ProfileIcon color={t.accent} size={18} />
            <Text style={{ color: t.fg, fontSize: 16, fontWeight: '600', marginLeft: 8 }}>{p.name}</Text>
          </View>
          <Text style={{ color: t.muted, fontSize: 12 }}>shares {p.spaceName} with you</Text>
          <Text style={{ color: t.muted, fontSize: 11, marginTop: 2 }} selectable>{shortDid(p.did)}</Text>
          <Body muted style={{ fontSize: 12, marginTop: 6, marginBottom: 0 }}>
            Not yet met in person: you know them through the Space. Meet and exchange codes to make it a direct
            connection.
          </Body>
        </Card>
      ))}

      <Body muted style={{ marginTop: 12, fontSize: 13 }}>
        A connection made in person is the strongest kind — you have met and exchanged codes. A connection through a
        Space is the Space's own vouching for a member, and counts until you meet face to face.
      </Body>
    </TabScreen>
  );
}

function WebConnections() {
  const t = useTheme();
  const [rows, setRows] = useState<Array<{ peerDid: string; peerName: string; status: string }> | null>(null);
  const [error, setError] = useState<string | null>(null);
  useFocusEffect(useCallback(() => {
    void (async () => {
      try { const c = await browserClient(); setRows((await c.api.myRelationships(await c.accessToken())).relationships); }
      catch (e) { setError((e as Error).message); }
    })();
  }, []));
  return (
    <TabScreen active="connections" title="Connections">
      <ErrorText error={error} />
      <Body>Your connections are kept on your phone, not on this organization’s server.</Body>
      <Body muted>Open Connections in the CoActOS app on your phone to see them or to connect with someone.</Body>
      {rows === null ? <Body muted>Loading…</Body> : rows.length === 0 ? null : <SectionTitle>Copied here by an earlier version</SectionTitle>}
      {rows?.map((r) => (
        <Card key={r.peerDid}>
          <View style={{ flexDirection: 'row', alignItems: 'center', marginBottom: 4 }}>
            <ProfileIcon color={t.accent} size={18} />
            <Text style={{ color: t.fg, fontSize: 16, fontWeight: '600', marginLeft: 8 }}>{r.peerName || shortDid(r.peerDid)}</Text>
          </View>
          <Text style={{ color: t.muted, fontSize: 12 }}>{r.status}</Text>
          <Text style={{ color: t.muted, fontSize: 11, marginTop: 2 }} selectable>{shortDid(r.peerDid)}</Text>
        </Card>
      ))}
      {rows?.length ? <Body muted style={{ marginTop: 12, fontSize: 13 }}>This copy is no longer updated. Only you can see it.</Body> : null}
    </TabScreen>
  );
}
