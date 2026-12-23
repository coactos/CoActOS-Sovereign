/** The profile this organization has of you: chosen on the phone, read-only in a linked browser. */
import { useRouter } from 'expo-router';
import { IS_WEB } from '../../../session';
import { useOrg } from '../../../org-context';
import { EarlierProfiles, ProfileChoice, SharedProfileView } from '../../../profile-choice';
import { useLoad } from '../../../use-load';
import { Body, Card, ErrorText, Screen } from '../../../ui';

export default function MyProfileHere() {
  const router = useRouter();
  const { session, me, error } = useOrg();
  return (
    <Screen title="My profile here" onBack={() => router.back()}>
      <ErrorText error={error} />
      {!session || !me ? null : IS_WEB
        ? <AsStored org={me.org.name} />
        : (
          <>
            <Body muted>Choose which of your profiles {me.org.name} gets. You can change it at any time.</Body>
            <ProfileChoice org={session.instance} orgName={me.org.name} />
          </>
        )}
    </Screen>
  );
}

export function AsStored({ org }: { org: string }) {
  const { data, error } = useLoad((s, tok) => s.api.myProfile(tok), []);
  return (
    <>
      <Body muted>This is the profile you chose for {org}, with the details you share. Every member can see it. Choose another or edit it in the app on your phone; your other profiles and private details are only there.</Body>
      <ErrorText error={error} />
      {data ? <Card>{data.profile ? <SharedProfileView profile={data.profile} /> : <Body muted>Your phone has not sent a profile yet. Open {org} in the app to send it.</Body>}</Card> : null}
      {data ? <EarlierProfiles earlier={data.earlier} org={org} /> : null}
    </>
  );
}
