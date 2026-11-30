/** Entry: the device shell goes to onboarding; a plain browser is a linked client. */
import { useEffect } from 'react';
import { ActivityIndicator, View } from 'react-native';
import { useRouter } from 'expo-router';
import { knownOrgs, orgParam } from '../session';
import { inDeviceShell } from '../device-bridge';

export default function Index() {
  const router = useRouter();
  useEffect(() => {
    (async () => {
      if (inDeviceShell()) { router.replace('/shell'); return; }
      const orgs = await knownOrgs();
      router.replace(orgs.length ? `/org/${orgParam(orgs[0].url)}` : '/link');
    })().catch(() => router.replace('/link'));
  }, [router]);
  return <View style={{ flex: 1, justifyContent: 'center' }}><ActivityIndicator /></View>;
}
