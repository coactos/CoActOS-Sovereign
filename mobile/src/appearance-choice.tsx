/** Light or dark, on this device. */
import { IS_WEB } from './session';
import { appearance, useAppearance, type Appearance } from './theme';
import { Card, Note, Segmented } from './ui';

export function AppearanceChoice() {
  const now = useAppearance();
  return (
    <Card>
      <Segmented<Appearance> label="Appearance" value={now} onChange={appearance.set} options={[['light', 'Light'], ['dark', 'Dark']]} />
      <Note>{`Only on this ${IS_WEB ? 'browser' : 'device'}.`}</Note>
    </Card>
  );
}
