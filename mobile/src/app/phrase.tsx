/** Shows the recovery phrase: right after creation (with a check) or on request from Home. */
import { useEffect, useState } from 'react';
import { ActivityIndicator, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { RecoveryPhraseScreen } from '../screens/onboarding';
import { pendingPhrase } from '../pending';
import { getDevice } from '../device';

export default function Phrase() {
  const router = useRouter();
  const { confirm } = useLocalSearchParams<{ confirm?: string }>();
  const [mnemonic, setMnemonic] = useState<string | null>(null);
  useEffect(() => {
    const handed = pendingPhrase.take();
    if (handed) setMnemonic(handed);
    else void getDevice().then((d) => d.vta.exportSeedPhrase()).then(setMnemonic);
  }, []);
  if (!mnemonic) return <View style={{ flex: 1, justifyContent: 'center' }}><ActivityIndicator /></View>;
  return <RecoveryPhraseScreen mnemonic={mnemonic} confirm={confirm === '1'} onDone={() => router.replace('/home')} />;
}
