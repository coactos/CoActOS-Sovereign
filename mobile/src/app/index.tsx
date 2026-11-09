/** Entry: send people to the right place for their platform and state. */
import { useEffect } from 'react';
import { ActivityIndicator, View } from 'react-native';
import { useRouter } from 'expo-router';
import { IS_WEB, knownOrgs, orgParam } from '../session';
import { getDevice } from '../device';
import { inDeviceShell } from '../device-bridge';

export default function Index() {
  const router = useRouter();
  useEffect(() => {
    (async () => {
      if (inDeviceShell()) { router.replace('/shell'); return; }
      if (IS_WEB) {
        const orgs = await knownOrgs();
        router.replace(orgs.length ? `/org/${orgParam(orgs[0].url)}` : '/link');
        return;
      }
      const hasVta = Boolean(await (await getDevice()).vta.getVta());
      router.replace(hasVta ? '/home' : '/welcome');
    })().catch(() => router.replace(IS_WEB ? '/link' : '/welcome'));
  }, [router]);
  return <View style={{ flex: 1, justifyContent: 'center' }}><ActivityIndicator /></View>;
}
