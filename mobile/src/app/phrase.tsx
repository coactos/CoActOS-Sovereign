/**
 * Shows the 24 words: for someone new (with a check, `confirm=1`) or on request from the settings.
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
import { started } from '../getting-started';

export default function Phrase() {
  const router = useRouter();
  const { confirm } = useLocalSearchParams<{ confirm?: string }>();
  const [mnemonic, setMnemonic] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const leave = () => (router.canGoBack() ? router.back() : router.replace('/profile'));
  useEffect(() => {
    void getDevice()
      .then((d) => d.vta.exportSeedPhrase())
      .then(setMnemonic)
      .catch((e: Error) => setError(e?.message ?? 'The 24 words could not be read on this device.'));
  }, []);
  if (error) {
    return (
      <Screen title="Your 24 words" onBack={leave}>
        <Body muted>Your identity is unaffected — the app just could not read the words for you now.</Body>
        <ErrorText error={error} />
        <Button label="Back" onPress={leave} />
      </Screen>
    );
  }
  if (!mnemonic) return <View style={{ flex: 1, justifyContent: 'center' }}><ActivityIndicator /></View>;
  return <RecoveryPhraseScreen mnemonic={mnemonic} confirm={confirm === '1'} onBack={leave} onDone={() => { if (confirm === '1') started.wordsWritten(); leave(); }} />;
}
