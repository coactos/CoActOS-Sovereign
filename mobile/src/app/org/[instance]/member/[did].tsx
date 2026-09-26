/** A member's profile within this organization. */
import { useEffect, useState } from 'react';
import { Text } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import type { MemberSummary } from '@coactos/client-core';
import { useOrg } from '../../../../org-context';
import { Body, Button, Card, ErrorText, Screen, useTheme } from '../../../../ui';
import { IS_WEB, orgParam } from '../../../../session';
import { getDevice } from '../../../../device';

export default function MemberProfile() {
  const t = useTheme();
  const router = useRouter();
  const { did } = useLocalSearchParams<{ did: string }>();
  const { session, me } = useOrg();
  const [member, setMember] = useState<MemberSummary | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!session || !did) return;
    void (async () => {
      try {
        setMember(await session.api.member(await session.token(), decodeURIComponent(did)));
      } catch (e) {
        setError((e as Error).message);
      }
    })();
  }, [session, did]);

  return (
    <Screen title={member?.displayName ?? 'Member'} onBack={() => router.back()}>
      <ErrorText error={error} />
      {member ? (
        <Card>
          <Text style={{ color: t.fg, fontSize: 15 }}>{member.isOrgAdmin ? 'Organization admin' : 'Member'}{member.did === me?.did ? ' · you' : ''}</Text>
          <Text style={{ color: t.muted, fontSize: 13, marginTop: 4 }}>Joined {new Date(member.joinedAt).toLocaleDateString()}</Text>
          <Text style={{ color: t.muted, fontSize: 12, marginTop: 12 }}>Identity (VTA)</Text>
          <Text style={{ color: t.fg, fontSize: 12 }} selectable>{member.did}</Text>
        </Card>
      ) : null}
      {member && member.did !== me?.did ? <KnowEachOther did={member.did} name={member.displayName} /> : null}
      <Body muted>Teams, projects and roles for each person will appear on their profile in a later update.</Body>
    </Screen>
  );
}

/** "We know each other": a relayed peer-relationship request (signed on this phone). */
function KnowEachOther({ did, name }: { did: string; name: string }) {
  const router = useRouter();
  const { session } = useOrg();
  const [known, setKnown] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (IS_WEB) return;
    void getDevice().then((d) => d.vta.listRelationships()).then((rs) => setKnown(rs.some((r) => r.peerDid === did))).catch(() => setKnown(false));
  }, [did]);
  if (IS_WEB) return <Body muted>To confirm you know {name}, use the CoActOS app on your phone.</Body>;
  if (known === null) return null;
  if (known) return <Body muted>You and {name} have confirmed you know each other (see your wallet).</Body>;
  return (
    <Card>
      <Body style={{ marginBottom: 4 }}>Do you know {name} personally? You can both confirm it; each of you then holds a signed credential of it.</Body>
      <ErrorText error={error} />
      <Button label="We know each other" kind="secondary" busy={busy} onPress={() => void (async () => {
        if (!session) return;
        setBusy(true);
        setError(null);
        try {
          const s = await (await getDevice()).client.connectWith(session.instance, did);
          router.push(`/org/${orgParam(session.instance)}/connection/${s.id}` as never);
        } catch (e) {
          setError((e as Error).message);
        } finally {
          setBusy(false);
        }
      })()} />
    </Card>
  );
}
