import { Stack, router, usePathname } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { appLock, needsUnlock } from '../app-lock';
import { inDeviceShell } from '../device-bridge';
import { Actions, Body, Button, Card, PageTitle, useTheme } from '../ui';
import { edge, PAGE_WIDTH } from '../theme';
import { terms } from '../terms';
import { TermsGate } from '../terms-gate';
import { runProbe } from '../probe';
import { onPushActionPerformed, pushDestination } from '../push';
import { knownOrgs } from '../session';
import { onLinkOpened } from '../open-link';

/** A notification that was tapped, until the identity is unlocked and its page can open. */
let tapped: Record<string, unknown> | null = null;
function openTapped() {
  if (!tapped || !appLock.isUnlocked()) return;
  const data = tapped;
  tapped = null;
  // After the page that unlocking leads to, so that Back goes there.
  void knownOrgs().then((orgs) => setTimeout(() => router.push(pushDestination(data, orgs) as never), 400)).catch(() => { /* the bell still shows it */ });
}
onPushActionPerformed((data) => { tapped = data; openTapped(); });
appLock.subscribe(openTapped);

/** A link that was opened from outside, until the identity is unlocked and its page can open. */
let link: string | null = null;
function openLink() {
  if (!link || !appLock.isUnlocked()) return;
  const page = link;
  link = null;
  setTimeout(() => router.push(page as never), 400);
}
onLinkOpened((page) => { link = page; openLink(); });
appLock.subscribe(openLink);

// Test hook: run the device probe at launch (results go to the Metro log).
if (process.env.EXPO_PUBLIC_AUTORUN_PROBE === '1') void runProbe();

export default function RootLayout() {
  const t = useTheme();
  const path = usePathname();
  const unlocked = useSyncExternalStore(appLock.subscribe, appLock.isUnlocked, appLock.isUnlocked);
  const agreed = useSyncExternalStore(terms.subscribe, terms.accepted, terms.accepted);
  // On the phone nothing shows before the identity is unlocked, however the page was reached.
  const locked = inDeviceShell() && needsUnlock(path, unlocked);
  useEffect(() => { if (locked) router.replace('/shell'); }, [locked]);
  return (
    <>
      <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: t.bg } }} />
      {locked ? <View style={[StyleSheet.absoluteFill, { backgroundColor: t.bg }]} /> : null}
      {inDeviceShell() && unlocked && !agreed ? <TermsGate /> : null}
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
  const [details, setDetails] = useState(false);
  // A screen that errors while loading its own data fails again on every retry, so there is also a way back.
  return (
    <ScrollView style={{ backgroundColor: t.bg }} contentContainerStyle={{ width: '100%', maxWidth: PAGE_WIDTH, alignSelf: 'center', padding: 20, paddingTop: edge('top', { more: 20 }) }}>
      <PageTitle>Something went wrong</PageTitle>
      <Body muted>This page could not be shown. Nothing you saved is lost.</Body>
      <Actions>
        <Button label="Try again" onPress={() => void retry()} />
        <Button label="Back to the start" kind="secondary" onPress={() => router.replace('/')} />
        <Button label={details ? 'Hide details' : 'Show details'} kind="link" onPress={() => setDetails(!details)} />
      </Actions>
      {details ? <Card><Text selectable style={{ fontFamily: 'Courier', fontSize: 14 }}>{[String(error?.message ?? error), ...String(error?.stack ?? '').split('\n').slice(0, 12)].join('\n')}</Text></Card> : null}
    </ScrollView>
  );
}
