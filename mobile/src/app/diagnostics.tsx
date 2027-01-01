import { useBack } from '../go-back';
import { DiagnosticsScreen } from '../screens/diagnostics';

export default function Diagnostics() {
  const back = useBack('/settings');
  return <DiagnosticsScreen onBack={back} />;
}
