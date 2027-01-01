/** The backup of this phone. */
import { useRouter } from 'expo-router';
import { BackupSection } from '../backup-section';
import { IS_WEB } from '../session';
import { Body, Screen } from '../ui';

export default function Backup() {
  const router = useRouter();
  return (
    <Screen title="Back up this phone" onBack={() => router.back()}>
      {IS_WEB ? <Body>The backup of your phone is made in the CoActOS app.</Body> : <BackupSection />}
    </Screen>
  );
}
