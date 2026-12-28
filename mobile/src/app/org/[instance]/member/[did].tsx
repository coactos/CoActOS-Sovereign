/** A member's organization card. */
import { View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useOrg } from '../../../../org-context';
import { AdminActions } from '../../../../admin-change';
import { LeaveOrRemove } from '../../../../leaving';
import { ReportOrBlock } from '../../../../report';
import { MemberRecognition } from '../../../../member-recognition';
import { MemberCard } from '../../../../member-card';
import { orgParam } from '../../../../session';
import { useLoad } from '../../../../use-load';
import { Actions, Button, Card, CardTitle, ErrorText, Identifier, Note, Screen } from '../../../../ui';

export default function MemberProfile() {
  const router = useRouter();
  const { did } = useLocalSearchParams<{ did: string }>();
  const { me } = useOrg();
  const { data: member, error, act, session } = useLoad((s, tok) => s.api.member(tok, decodeURIComponent(did)), [did]);
  const base = session ? `/org/${orgParam(session.instance)}` : '';
  const you = member !== null && member.did === me?.did;

  return (
    <Screen title="Organization card" onBack={() => router.back()}>
      <ErrorText error={error} />
      {member && me ? (
        <>
          <MemberCard member={member} orgName={me.org.name} you={you} />
          {you ? (
            <Actions even>
              <Button label="Show my card" onPress={() => router.push(`${base}/my-card` as never)} />
              <Button label="Edit my card" kind="secondary" onPress={() => router.push(`${base}/my-profile` as never)} />
            </Actions>
          ) : member.agent ? (
            <Button label="About this agent" onPress={() => router.push(`${base}/agent/${member.agent!.id}` as never)} />
          ) : (
            <Actions even>
              <Button label="Message" onPress={() => void act(async (s, tok) => {
                const { id } = await s.api.startConversation(tok, { kind: 'direct', did: member.did });
                router.push(`${base}/chat/${id}` as never);
              })} />
              {me.payments?.members ? <Button label="Pay or ask for money" kind="secondary" onPress={() => router.push(`${base}/pay-member/${encodeURIComponent(member.did)}` as never)} /> : null}
              <Button label="Connect" kind="secondary" onPress={() => router.push(`${base}/connect-member` as never)} />
            </Actions>
          )}
          <MemberRecognition did={member.did} name={member.displayName} you={you} />
          <Card>
            <CardTitle>Identity</CardTitle>
            <Note>It proves that messages and signatures here are really {you ? 'yours' : member.agent ? 'its own' : `from ${member.displayName}`}.</Note>
            <Identifier value={member.did} />
          </Card>
          <View style={{ gap: 10, marginTop: 6 }}>
            <AdminActions member={member} you={you} />
            {you ? null : <ReportOrBlock did={member.did} name={member.displayName} person={!member.agent} />}
            <LeaveOrRemove member={member} you={you} />
          </View>
        </>
      ) : null}
    </Screen>
  );
}
