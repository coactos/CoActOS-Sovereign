import { useRouter } from 'expo-router';
import { CreateIdentityScreen } from '../screens/onboarding';
import { pendingPhrase } from '../pending';

export default function Create() {
  const router = useRouter();
  return (
    <CreateIdentityScreen
      onBack={() => router.back()}
      onCreated={(mnemonic) => {
        pendingPhrase.set(mnemonic);
        router.replace({ pathname: '/phrase', params: { confirm: '1' } });
      }}
    />
  );
}
