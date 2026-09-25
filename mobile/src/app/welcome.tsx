import { useRouter } from 'expo-router';
import { WelcomeScreen } from '../screens/onboarding';

export default function Welcome() {
  const router = useRouter();
  return <WelcomeScreen onCreate={() => router.push('/create')} onRestore={() => router.push('/restore')} />;
}
