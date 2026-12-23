/** A member's profile within this organization. */
import { useEffect, useState } from 'react';
import { Text } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { SKILL_LEVEL_LABELS, type MemberSummary } from '@coactos/client-core';
import { useOrg } from '../../../../org-context';
import { SharedProfileView } from '../../../../profile-choice';
import { Body, Button, Card, ErrorText, Screen, SectionTitle, useTheme } from '../../../../ui';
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
      {member ? (
        <>
          <SectionTitle>Profile</SectionTitle>
          {member.profile ? <Card><SharedProfileView profile={member.profile} /></Card> : <Body muted>No profile shown here yet.</Body>}
          <SectionTitle>Skills</SectionTitle>
          {member.skills?.length ? null : <Body muted>No skills shown here yet.</Body>}
          {member.skills?.map((s) => (
            <Card key={s.uuid}>
              <Text style={{ color: t.fg, fontSize: 16, fontWeight: '600' }}>{s.name} · {SKILL_LEVEL_LABELS[s.mastery]}</Text>
              {s.category ? <Text style={{ color: t.muted, fontSize: 13 }}>{s.category}</Text> : null}
              {s.description ? <Text style={{ color: t.muted, fontSize: 13 }}>{s.description}</Text> : null}
            </Card>
          ))}
        </>
      ) : null}
      {member && member.did !== me?.did ? (
        <Card>
          <Body muted>
            To connect with someone in person — meet and exchange codes — use Connections on this
            device. Connections are between the two of you; this organization does not broker them.
          </Body>
          <Button label="Open Connections" kind="secondary" onPress={() => router.push('/connections')} />
        </Card>
      ) : null}
      <Body muted>Someone’s teams, projects and roles are not shown here yet.</Body>
    </Screen>
  );
}
