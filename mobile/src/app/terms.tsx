/** The terms of use, to read again. Accepting them is asked in TermsGate. */
import { useBack } from '../go-back';
import { TermsText } from '../terms-gate';
import { Screen } from '../ui';

export default function Terms() {
  const back = useBack('/settings');
  return <Screen title="Terms of use" onBack={back}><TermsText /></Screen>;
}
