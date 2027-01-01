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
import { Body, Button, Card, EmptyState, ErrorText, ListSection, SectionPart, SectionRow, SectionTitle, shortDid, ShortList, useTheme } from '../ui';
import { ConnectionsIcon, GroupsIcon, ProfileIcon } from '../icons';
import { TabScreen } from '../tabs';
import { connections, type Relationship } from '../connections';
import { howMet, people } from '../connection-words';
import { finishConnections } from '../org-connections';
import { knownThroughSpaces, type SpacePeer } from '../people-known';

const ABOUT = (
  <>
    <Body>The people you know. The strongest way to connect is to meet: you scan each other’s codes, and each of you signs that you know the other.</Body>
    <Body>That works without internet and without any organization. The signed proof stays on your two phones. It is called a Verifiable Relationship Credential (VRC).</Body>
  </>
);

export default function Connections() {
  // Connections stay on the phone; a linked browser can only show what an earlier app copied here.
  return IS_WEB ? <WebConnections /> : <PhoneConnections />;
}

function PhoneConnections() {
  const t = useTheme();
  const router = useRouter();
  const [met, setMet] = useState<Relationship[] | null>(null);
  const [known, setKnown] = useState<SpacePeer[]>([]);
  const [error, setError] = useState<string | null>(null);
  useFocusEffect(useCallback(() => {
    void (async () => {
      try {
        const list = await connections.list();
        setMet(list);
        setKnown(await knownThroughSpaces(list));
        // What someone confirmed since, over an organization.
        if (await finishConnections()) { const now = await connections.list(); setMet(now); setKnown(await knownThroughSpaces(now)); }
      } catch (e) { setError((e as Error).message); }
    })();
  }, []));

  const meet = () => router.push('/connect-in-person' as never);
  const open = (did: string) => () => router.push(`/my-connection/${encodeURIComponent(did)}` as never);
  return (
    <TabScreen active="connections" title="Connections" about={ABOUT}>
      <ErrorText error={error} />
      <Button full label="Connect in person" icon={<ProfileIcon color={t.onAccent} size={18} />} onPress={meet} />
      <View style={{ height: 8 }} />
      {met?.length === 0 && known.length === 0
        ? <EmptyState icon={<ConnectionsIcon color={t.muted} size={30} />} title="No connections yet" hint="Meet someone who has CoActOS, and scan each other’s codes." /> : null}
      {met && (met.length || known.length) ? (
        <ListSection icon={<ConnectionsIcon color={t.accent} size={22} />} title="Confirmed" summary={met.length ? people(met.length) : 'Nobody yet'}
          about="People you connected with directly. You each signed that you know the other.">
          {met.length ? null : <SectionPart><Body muted>When you meet someone, press “Connect in person”.</Body></SectionPart>}
          <ShortList items={met} things="people" render={(p) => (
            <SectionRow key={p.remoteDid} title={p.remoteName || shortDid(p.remoteDid)} subtitle={`${howMet(p)}${p.verified ? '' : ' · not complete yet'}`} onPress={open(p.remoteDid)} />
          )} />
        </ListSection>
      ) : null}
      {known.length ? (
        <ListSection icon={<GroupsIcon color={t.accent} size={22} />} title="Through your Spaces" summary={people(known.length)}
          about="Members of Spaces you are in. You know them because the Space does. Once you meet and connect in person, they move to your confirmed connections.">
          <ShortList items={known} things="people" render={(p) => <SectionRow key={p.did} title={p.name} subtitle={p.spaces.join(', ')} onPress={open(p.did)} />} />
        </ListSection>
      ) : null}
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
          <Text style={{ color: t.muted, fontSize: 14 }}>{r.status}</Text>
          <Text style={{ color: t.muted, fontSize: 14, marginTop: 2 }} selectable>{shortDid(r.peerDid)}</Text>
        </Card>
      ))}
      {rows?.length ? <Body muted style={{ marginTop: 12, fontSize: 14 }}>This copy is no longer updated. Only you can see it.</Body> : null}
    </TabScreen>
  );
}
