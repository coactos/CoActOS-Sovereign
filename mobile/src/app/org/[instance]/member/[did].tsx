/** A member's organization card. */
import { useState } from 'react';
import { Text } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useOrg } from '../../../../org-context';
import { AdminActions } from '../../../../admin-change';
import { LeaveOrRemove } from '../../../../leaving';
import { MemberCard } from '../../../../member-card';
import { orgParam } from '../../../../session';
import { useLoad } from '../../../../use-load';
import { Button, Card, ErrorText, Note, Screen, useTheme } from '../../../../ui';

export default function MemberProfile() {
  const t = useTheme();
  const router = useRouter();
  const { did } = useLocalSearchParams<{ did: string }>();
  const { me } = useOrg();
  const { data: member, error, act, session } = useLoad((s, tok) => s.api.member(tok, decodeURIComponent(did)), [did]);
  const [showId, setShowId] = useState(false);
  const base = session ? `/org/${orgParam(session.instance)}` : '';
  const you = member !== null && member.did === me?.did;

  return (
    <Screen title="Organization card" onBack={() => router.back()}>
      <ErrorText error={error} />
      {member && me ? (
        <>
          <MemberCard member={member} orgName={me.org.name} you={you} />
          {you ? (
            <>
              <Button label="Show my card" onPress={() => router.push(`${base}/my-card` as never)} />
              <Button label="Edit" kind="secondary" onPress={() => router.push(`${base}/my-profile` as never)} />
            </>
          ) : member.agent ? (
            <Button label="About this agent" onPress={() => router.push(`${base}/agent/${member.agent!.id}` as never)} />
          ) : (
            <>
              <Button label="Message" onPress={() => void act(async (s, tok) => {
                const { id } = await s.api.startConversation(tok, { kind: 'direct', did: member.did });
                router.push(`${base}/chat/${id}` as never);
              })} />
              {me.payments?.members ? <Button label="Pay or ask for money" kind="secondary" onPress={() => router.push(`${base}/pay-member/${encodeURIComponent(member.did)}` as never)} /> : null}
              <Button label="Connect" kind="secondary" onPress={() => router.push(`${base}/connect-member` as never)} />
            </>
          )}
          <Button label={showId ? 'Hide identity' : 'Show identity'} kind="link" onPress={() => setShowId(!showId)} />
          {showId ? <Card><Note>The identity {you ? 'you use' : `${member.displayName} uses`} here. It proves that messages and signatures are really {you ? 'yours' : member.agent ? 'its own' : 'theirs'}.</Note><Text style={{ color: t.fg, fontSize: 14, marginTop: 6 }} selectable>{member.did}</Text></Card> : null}
          <AdminActions member={member} you={you} />
          <LeaveOrRemove member={member} you={you} />
        </>
      ) : null}
    </Screen>
  );
}
