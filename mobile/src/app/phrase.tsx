/**
 * Shows the recovery phrase: right after creation (with a check) or on request from Home.
 *
 * A failure here must not be a dead end: if the phrase cannot be read, say so and offer the
 * way back, rather than letting the rejection fall through to the app's error screen (where
 * the only move is to quit the app).
 */
import { useEffect, useState } from 'react';
import { ActivityIndicator, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { RecoveryPhraseScreen } from '../screens/recovery-phrase';
import { Body, Button, ErrorText, Screen } from '../ui';
import { getDevice } from '../device';

export default function Phrase() {
  const router = useRouter();
  const { confirm } = useLocalSearchParams<{ confirm?: string }>();
  const [mnemonic, setMnemonic] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    void getDevice()
      .then((d) => d.vta.exportSeedPhrase())
      .then(setMnemonic)
      .catch((e: Error) => setError(e?.message ?? 'The recovery phrase could not be read on this device.'));
  }, []);
  if (error) {
    return (
      <Screen title="Your recovery phrase" onBack={() => router.replace('/profile')}>
        <Body muted>Your identity is unaffected — the app just could not read the phrase for you now.</Body>
        <ErrorText error={error} />
        <Button label="Back" onPress={() => router.replace('/profile')} />
      </Screen>
    );
  }
  if (!mnemonic) return <View style={{ flex: 1, justifyContent: 'center' }}><ActivityIndicator /></View>;
  return <RecoveryPhraseScreen mnemonic={mnemonic} confirm={confirm === '1'} onDone={() => router.replace('/profile')} />;
}
