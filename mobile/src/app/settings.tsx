/** The settings of this phone: keeping the identity safe, unlocking, appearance, and what there is to read. */
import { useCallback, useState } from 'react';
import { Linking } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import { VERSION } from '@coactos/client-core';
import { AppearanceChoice } from '../appearance-choice';
import { backupStatus } from '../backup';
import { lastBackupText } from '../backup-reminder';
import { biometricSupport, enrolledAgent, forgetBiometric, type BiometricSupport } from '../biometric';
import { BackupIcon, CloseIcon, DocumentIcon, InfoIcon, LockIcon, MembersIcon, ScanIcon } from '../icons';
import { backupReminders } from '../phone-notices';
import { IS_WEB } from '../session';
import { PRIVACY_URL } from '../terms';
import { Button, Card, CardTitle, Checkbox, ErrorText, Note, Row, Screen, SectionTitle, useTheme } from '../ui';

export default function Settings() {
  const t = useTheme();
  const router = useRouter();
  const [backup, setBackup] = useState<string | undefined>();
  const [remind, setRemind] = useState(() => !IS_WEB && !backupReminders.off());
  useFocusEffect(useCallback(() => {
    if (!IS_WEB) backupStatus().then((s) => setBackup(lastBackupText(s.madeAt, Date.now())), () => { /* its own page says why */ });
  }, []));
  const go = (path: string) => () => router.push(path as never);
  return (
    <Screen title="Settings" onBack={() => (router.canGoBack() ? router.back() : router.replace('/profile'))}>
      {IS_WEB ? <AppearanceChoice /> : (
        <>
          <SectionTitle>Keep it safe</SectionTitle>
          <Row icon={<BackupIcon color={t.accent} size={20} />} title="Back up this phone" subtitle={backup} onPress={go('/backup')} />
          <Row icon={<LockIcon color={t.accent} size={20} />} title="My 24 words" subtitle="They bring your identity back" onPress={go('/phrase')} />
          <Card><Checkbox label="Remind me when a backup is due" checked={remind} onChange={(on) => { backupReminders.set(on); setRemind(on); }} /></Card>

          <SectionTitle>This phone</SectionTitle>
          <AppearanceChoice />
          <UnlockChoice />

          <SectionTitle>Organizations</SectionTitle>
          <Row icon={<MembersIcon color={t.accent} size={20} />} title="Join or start an organization" onPress={go('/find-organization')} />
          <Row icon={<ScanIcon color={t.accent} size={20} />} title="Scan a code" onPress={go('/add')} />

          <SectionTitle>About</SectionTitle>
          <Row icon={<DocumentIcon color={t.accent} size={20} />} title="Terms of use" onPress={go('/terms')} />
          <Row icon={<DocumentIcon color={t.accent} size={20} />} title="Privacy policy" subtitle="Opens in your browser" onPress={() => void Linking.openURL(PRIVACY_URL)} />
          <Row icon={<InfoIcon color={t.accent} size={20} />} title="Diagnostics" subtitle={`CoActOS ${VERSION}`} onPress={go('/diagnostics')} />

          <SectionTitle>Leave CoActOS</SectionTitle>
          <Row icon={<CloseIcon color={t.danger} size={20} />} title="Delete my identity" subtitle="From this phone and from every organization" onPress={go('/delete-identity')} />
        </>
      )}
    </Screen>
  );
}

/** Opening the app with a fingerprint or face, where this device can. */
function UnlockChoice() {
  const [bio, setBio] = useState<BiometricSupport>({ available: false, label: 'biometrics' });
  const [enrolled, setEnrolled] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useFocusEffect(useCallback(() => {
    void biometricSupport().then((b) => { setBio(b); setEnrolled(enrolledAgent()); }).catch((e: Error) => setError(e.message));
  }, []));
  if (!bio.available) return <ErrorText error={error} />;
  return (
    <Card>
      <CardTitle>{`Unlock with ${bio.label}`}</CardTitle>
      <Note>{enrolled ? 'On. Your passphrase works too.' : 'Off. It is offered the next time you unlock with your passphrase.'}</Note>
      <ErrorText error={error} />
      {enrolled ? <Button label="Turn it off" kind="secondary" onPress={() => void forgetBiometric().then(() => setEnrolled(null)).catch((e: Error) => setError(e.message))} /> : null}
    </Card>
  );
}
