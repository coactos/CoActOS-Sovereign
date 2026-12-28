/** The terms of use, to read again. Accepting them is asked in TermsGate. */
import { useRouter } from 'expo-router';
import { TermsText } from '../terms-gate';
import { Screen } from '../ui';

export default function Terms() {
  const router = useRouter();
  return <Screen title="Terms of use" onBack={() => router.back()}><TermsText /></Screen>;
}
