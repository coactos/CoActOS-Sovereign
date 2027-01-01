/** The person's profiles, opened from the Personal Space. `start` opens one of them, or `new` begins one. */
import { useLocalSearchParams } from 'expo-router';
import { useBack } from '../go-back';
import { ProfilesSection } from '../profiles-section';
import { IS_WEB } from '../session';
import { Body, Screen } from '../ui';

export default function MyProfiles() {
  const back = useBack();
  const { start } = useLocalSearchParams<{ start?: string }>();
  return (
    <Screen title="My profiles" onBack={back}>
      {IS_WEB ? <Body>Your profiles are on your phone. Open them in the CoActOS app.</Body> : <ProfilesSection start={start} onSent={() => { /* shown in the list itself */ }} />}
    </Screen>
  );
}
