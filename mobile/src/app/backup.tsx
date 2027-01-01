/** The backup of this phone. */
import { useBack } from '../go-back';
import { BackupSection } from '../backup-section';
import { IS_WEB } from '../session';
import { Body, Screen } from '../ui';

export default function Backup() {
  const back = useBack('/settings');
  return (
    <Screen title="Back up this phone" onBack={back}>
      {IS_WEB ? <Body>The backup of your phone is made in the CoActOS app.</Body> : <BackupSection />}
    </Screen>
  );
}
