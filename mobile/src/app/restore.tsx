import { useRouter } from 'expo-router';
import { RestoreScreen } from '../screens/onboarding';

export default function Restore() {
  const router = useRouter();
  return <RestoreScreen onBack={() => router.back()} onRestored={() => router.replace('/home')} />;
}
