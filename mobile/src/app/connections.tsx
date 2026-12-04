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
import { useFocusEffect } from 'expo-router';
import { browserClient, IS_WEB } from '../session';
import { SvgXml } from 'react-native-svg';
import QRCode from 'qrcode';
import { Body, Button, Card, ErrorText, Field, SectionTitle, shortDid, useTheme } from '../ui';
import { LinkIcon, ProfileIcon, ScanIcon } from '../icons';
import { TabScreen } from '../tabs';
import { QrScanner } from '../qr-scanner';
import { connections, type Relationship } from '../connections';
import { spaces } from '../spaces';
import { profile } from '../profile';

/** Someone trusted through a shared Space, rather than by a face-to-face exchange. */
interface SpacePeer { did: string; name: string; spaceName: string }

export default function Connections() {
  const t = useTheme();
  const [qr, setQr] = useState<string | null>(null);
  const [peers, setPeers] = useState<Relationship[]>([]);
  const [spacePeers, setSpacePeers] = useState<SpacePeer[]>([]);
  const [scanning, setScanning] = useState(false);
  const [pasted, setPasted] = useState('');
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const reload = useCallback(() => {
    void (async () => {
      if (IS_WEB) return; // P2: connections mirror to the server
      try {
        const me = await profile.identity();
        const o = await connections.myOobi();
        let code: string | null = null;
        if (o.oobi) {
          try {
            code = await QRCode.toString(o.oobi, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' });
          } catch { code = null; }
        }
        setQr(code);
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

  const connect = async (code: string) => {
    setBusy(true); setError(null); setMessage(null);
    try {
      const r = await connections.connect(code.trim());
      setMessage(r.message); setPasted(''); setScanning(false); reload();
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };

  // P2: a linked browser reads the connections mirrored on its instance.
  if (IS_WEB) return <WebConnections />;

  const disconnect = async (p: Relationship) => {
    setError(null);
    try { await connections.disconnect(p.remoteDid); reload(); }
    catch (e) { setError((e as Error).message); }
  };

  return (
    <TabScreen active="connections" title="Connections">
      <ErrorText error={error} />
      {message ? <Body>{message}</Body> : null}

      <SectionTitle>Connect in person</SectionTitle>
      <Body muted>
        The way two people become connections is to meet and scan each other's code. Your code proves who you are; theirs
        proves who they are — the meeting is what makes it a connection you can trust.
      </Body>

      {qr ? (
        <Card>
          <Text style={{ color: t.fg, fontWeight: '600' }}>Your code</Text>
          <Body muted style={{ fontSize: 12 }}>The other person scans this with their CoActOS app.</Body>
          <View style={{ backgroundColor: '#fff', padding: 12, borderRadius: 12, alignSelf: 'flex-start', marginTop: 4 }}>
            <SvgXml xml={qr} width={220} height={220} />
          </View>
        </Card>
      ) : (
        <Body muted>No code yet — open the device agent first.</Body>
      )}

      {scanning
        ? <QrScanner onData={(text) => void connect(text)} onClose={() => setScanning(false)} />
        : <Button label="Scan their code" icon={<ScanIcon color={t.onAccent} size={18} />} onPress={() => { setScanning(true); setError(null); setMessage(null); }} busy={busy} />}

      <Body muted style={{ marginTop: 8, fontSize: 13 }}>…or paste their code instead (less certain, but useful when you cannot meet):</Body>
      <Field label="Their code" value={pasted} onChangeText={setPasted} autoCapitalize="none" autoCorrect={false} multiline placeholder="ooobi:…" />
      <Button label="Connect" kind="secondary" icon={<LinkIcon color={t.accent} size={18} />} onPress={() => connect(pasted)} busy={busy} disabled={!pasted.trim()} />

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
            {p.status}{p.direction ? ` · ${p.direction}` : ''}{p.personhoodStatus ? ` · ${p.personhoodStatus}` : ''}
          </Text>
          <Text style={{ color: t.muted, fontSize: 11, marginTop: 2 }} selectable>{shortDid(p.remoteDid)}</Text>
          <View style={{ flexDirection: 'row', marginTop: 8 }}>
            <Button label="Disconnect" kind="link" onPress={() => disconnect(p)} />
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
      {rows === null ? <Body muted>Loading…</Body> : rows.length === 0 ? <Body muted>No connections yet. Meet someone on your phone and they will show here.</Body> : null}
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
      <Body muted style={{ marginTop: 12, fontSize: 13 }}>Connections are made in person on your phone; they are mirrored here so you can use them across the app.</Body>
    </TabScreen>
  );
}
