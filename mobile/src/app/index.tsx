/** Entry: the device shell goes to onboarding; a plain browser is gated to /link. */
import { useEffect } from 'react';
import { ActivityIndicator, View } from 'react-native';
import { useRouter } from 'expo-router';
import { inDeviceShell } from '../device-bridge';

export default function Index() {
  const router = useRouter();
  useEffect(() => {
    // The device shell has its own identity and goes to onboarding. A plain browser is a
    // linked client: /link alone decides (show the QR, or go straight in if already linked).
    if (inDeviceShell()) { router.replace('/shell'); return; }
    router.replace('/link');
  }, [router]);
  return <View style={{ flex: 1, justifyContent: 'center' }}><ActivityIndicator /></View>;
}
