import { Stack, router } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { Pressable, ScrollView, Text, View } from 'react-native';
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

/**
 * Surfaces a render crash instead of leaving a blank screen (Expo Router picks
 * this up from the root layout). On a device this is the only way to see what an
 * uncaught error in a screen was — there is no console to read after the fact.
 */
export function ErrorBoundary({ error, retry }: { error: Error; retry: () => Promise<void> }) {
  const t = useTheme();
  return (
    <View style={{ flex: 1, backgroundColor: t.bg }}>
      <ScrollView contentContainerStyle={{ padding: 24, paddingTop: 72 }}>
        <Text style={{ color: t.fg, fontSize: 20, fontWeight: '700' }}>Something went wrong</Text>
        <Text style={{ color: t.muted, marginTop: 6 }}>This screen hit an error. The details below are what the app reported.</Text>
        <View style={{ backgroundColor: t.card, borderRadius: 10, padding: 12, marginTop: 16 }}>
          <Text selectable style={{ color: t.fg, fontFamily: 'Courier', fontSize: 13 }}>
            {String(error?.message ?? error)}
          </Text>
          {error?.stack ? <Text selectable style={{ color: t.muted, fontFamily: 'Courier', fontSize: 11, marginTop: 8 }}>{String(error.stack).split('\n').slice(0, 12).join('\n')}</Text> : null}
        </View>
        <Pressable onPress={() => void retry()} accessibilityRole="button" style={{ marginTop: 20 }}>
          <Text style={{ color: t.accent, fontWeight: '600' }}>Try again</Text>
        </Pressable>
        {/* A screen that errors while loading its own data fails again on every retry, which
            leaves quitting the app as the only way out. This is the way back instead. */}
        <Pressable onPress={() => router.replace('/')} accessibilityRole="button" style={{ marginTop: 14 }}>
          <Text style={{ color: t.muted, fontWeight: '600' }}>Back to the app</Text>
        </Pressable>
      </ScrollView>
    </View>
  );
}
