/** Joining or starting an organization, for someone who wants one more, or their first. */
import { useRouter } from 'expo-router';
import { Body, Button, Screen } from '../ui';
import { WaysIn } from '../ways-in';

export default function FindOrganization() {
  const router = useRouter();
  return (
    <Screen title="Find your people" onBack={() => (router.canGoBack() ? router.back() : router.replace('/personal' as never))}>
      <Body muted>Organizations are where CoActOS comes to life. You can be in as many as you like. A website opens in your browser, and its button to join brings you back here.</Body>
      <WaysIn />
      <Button label="I am already a member somewhere" kind="link" onPress={() => router.push('/connect-org')} />
    </Screen>
  );
}
