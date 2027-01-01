/** Joining or starting an organization, for someone who wants one more, or their first. */
import { useRouter } from 'expo-router';
import { useBack } from '../go-back';
import { GroupsIcon } from '../icons';
import { Body, Row, Screen, SectionTitle, useTheme } from '../ui';
import { WaysIn } from '../ways-in';

export default function FindOrganization() {
  const t = useTheme();
  const router = useRouter();
  const back = useBack('/personal');
  return (
    <Screen title="Join or start an organization" onBack={back}
      about={<Body>Organizations are where CoActOS comes to life, and you can be in as many as you like. A website opens in your browser. The button to join there brings you back here.</Body>}>
      <WaysIn />
      <SectionTitle>Already a member?</SectionTitle>
      <Row icon={<GroupsIcon color={t.accent} size={20} />} title="One of my organizations is missing" subtitle="Bring it back into your list" onPress={() => router.push('/missing-organization' as never)} />
    </Screen>
  );
}
