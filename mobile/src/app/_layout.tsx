import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useTheme } from '../ui';
import { runProbe } from '../probe';

// Test hook: run the device probe at launch (results go to the Metro log).
if (process.env.EXPO_PUBLIC_AUTORUN_PROBE === '1') void runProbe();

export default function RootLayout() {
  const t = useTheme();
  return (
    <>
      <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: t.bg } }} />
      <StatusBar style="auto" />
    </>
  );
}
