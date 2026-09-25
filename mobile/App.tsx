/**
 * Phase 3 app: identity onboarding and organizations. A simple in-memory
 * route stack; Phase 4 replaces it with Expo Router and the full app shell.
 */
import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Linking, View } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { getDevice, type SavedInstance } from './src/device';
import { runProbe } from './src/probe';
import { useTheme } from './src/ui';
import { CreateIdentityScreen, RecoveryPhraseScreen, RestoreScreen, WelcomeScreen } from './src/screens/onboarding';
import { AddOrganizationScreen, HomeScreen, OrganizationScreen } from './src/screens/organizations';
import { DiagnosticsScreen } from './src/screens/diagnostics';

type Route =
  | { name: 'loading' }
  | { name: 'welcome' }
  | { name: 'create' }
  | { name: 'restore' }
  | { name: 'phrase'; mnemonic: string; confirm: boolean }
  | { name: 'home' }
  | { name: 'add'; link?: string }
  | { name: 'org'; instance: SavedInstance }
  | { name: 'diagnostics' };

// Test hook: run the device probe at launch (results go to the Metro log).
if (process.env.EXPO_PUBLIC_AUTORUN_PROBE === '1') void runProbe();

export default function App() {
  const t = useTheme();
  const [route, setRoute] = useState<Route>({ name: 'loading' });
  const [pendingLink, setPendingLink] = useState<string | null>(null);

  useEffect(() => {
    (async () => {
      const d = await getDevice();
      setRoute((await d.vta.getVta()) ? { name: 'home' } : { name: 'welcome' });
    })().catch(() => setRoute({ name: 'welcome' }));
  }, []);

  // coactos:// links opened from outside the app (dev and store builds register the scheme).
  const onLink = useCallback((url: string | null) => {
    if (url?.startsWith('coactos://')) setPendingLink(url);
  }, []);
  useEffect(() => {
    void Linking.getInitialURL().then(onLink);
    const sub = Linking.addEventListener('url', ({ url }) => onLink(url));
    return () => sub.remove();
  }, [onLink]);
  useEffect(() => {
    if (pendingLink && route.name === 'home') {
      setRoute({ name: 'add', link: pendingLink });
      setPendingLink(null);
    }
  }, [pendingLink, route.name]);

  const home = () => setRoute({ name: 'home' });

  let screen;
  switch (route.name) {
    case 'loading':
      screen = <View style={{ flex: 1, justifyContent: 'center' }}><ActivityIndicator /></View>;
      break;
    case 'welcome':
      screen = <WelcomeScreen onCreate={() => setRoute({ name: 'create' })} onRestore={() => setRoute({ name: 'restore' })} />;
      break;
    case 'create':
      screen = <CreateIdentityScreen onBack={() => setRoute({ name: 'welcome' })} onCreated={(mnemonic) => setRoute({ name: 'phrase', mnemonic, confirm: true })} />;
      break;
    case 'restore':
      screen = <RestoreScreen onBack={() => setRoute({ name: 'welcome' })} onRestored={home} />;
      break;
    case 'phrase':
      screen = <RecoveryPhraseScreen mnemonic={route.mnemonic} confirm={route.confirm} onDone={home} />;
      break;
    case 'home':
      screen = (
        <HomeScreen
          onAdd={() => setRoute({ name: 'add' })}
          onOpen={(instance) => setRoute({ name: 'org', instance })}
          onShowPhrase={async () => setRoute({ name: 'phrase', mnemonic: await (await getDevice()).vta.exportSeedPhrase(), confirm: false })}
          onDiagnostics={() => setRoute({ name: 'diagnostics' })}
        />
      );
      break;
    case 'add':
      screen = <AddOrganizationScreen initialLink={route.link} onBack={home} onDone={home} />;
      break;
    case 'org':
      screen = <OrganizationScreen instance={route.instance} onBack={home} />;
      break;
    case 'diagnostics':
      screen = <DiagnosticsScreen onBack={home} />;
      break;
  }

  return (
    <View style={{ flex: 1, backgroundColor: t.bg }}>
      {screen}
      <StatusBar style="auto" />
    </View>
  );
}
