import { useRouter } from 'expo-router';
import { DiagnosticsScreen } from '../screens/diagnostics';

export default function Diagnostics() {
  const router = useRouter();
  return <DiagnosticsScreen onBack={() => router.back()} />;
}
