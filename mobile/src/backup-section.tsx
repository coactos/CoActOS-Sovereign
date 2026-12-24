/** The backup of this phone, in the Personal Space: when the last one was made, and making one. */
import { useCallback, useState } from 'react';
import { Text } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import { backupStatus, confirmBackup, makeBackup, type MadeBackup } from './backup';
import { backupReminder, lastBackupText, type BackupStatus } from './backup-reminder';
import { waitingForChoice } from './restored-orgs';
import { knownOrgs } from './session';
import { Body, Button, Card, ErrorText, SectionTitle, useTheme } from './ui';

const REMINDERS = {
  none: null,
  never: 'If you lose this phone or remove the app, what is only here is gone. A backup file and your 24 words bring it back.',
  changed: 'Things have changed since then. A new backup would include them.',
  old: 'That was a while ago, and things have changed since. It is a good time for a new one.',
};

export function BackupSection() {
  const t = useTheme();
  const router = useRouter();
  const [status, setStatus] = useState<BackupStatus | null>(null);
  const [waiting, setWaiting] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [made, setMade] = useState<MadeBackup | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const load = useCallback(() => {
    backupStatus().then(setStatus, (e: Error) => setError(e.message));
    void (async () => {
      const orgs = await knownOrgs();
      const urls = await waitingForChoice(orgs.map((o) => o.url));
      setWaiting(orgs.filter((o) => urls.includes(o.url)).map((o) => o.orgName));
    })().catch(() => { /* shown again next time */ });
  }, []);
  useFocusEffect(load);

  const make = async () => {
    setBusy(true); setError(null); setMade(null); setNote(null);
    try {
      const b = await makeBackup();
      if (!b) setNote('You closed the list without choosing a place, so no backup was saved.');
      else if (b.went === 'copied') setNote('The file was only copied, not saved, so this does not count as a backup. Make it again and choose a place to save it.');
      else setMade(b);
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };

  const answer = async (elsewhere: boolean) => {
    setBusy(true); setError(null);
    try {
      if (elsewhere) { await confirmBackup(made!); load(); }
      setNote(elsewhere ? `Good. Your backup is ${made!.name}. You need that file and your 24 words to restore it.`
        : 'Then it does not count as your backup yet. If this phone is lost, a copy on it is lost too. Make a backup again and choose another place.');
      setMade(null);
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };

  const reminder = status ? REMINDERS[backupReminder(status, Date.now())] : null;
  return (
    <>
      {waiting.length ? (
        <Card>
          <Body>You restored this phone. {waiting.join(' and ')} may still have skills or a profile of yours. Nothing is sent there until that is settled.</Body>
          <Button label="See what is there" onPress={() => router.push('/restored' as never)} />
        </Card>
      ) : null}
      <SectionTitle>Backup</SectionTitle>
      <Card>
        <Text style={{ color: t.fg, fontSize: 16, fontWeight: '600' }}>{status ? lastBackupText(status.madeAt, Date.now()) : 'Checking your last backup…'}</Text>
        {reminder ? <Body>{reminder}</Body> : null}
        <Body muted>One encrypted file with your organizations, documents, assets, skills, profiles and connections. No organization gets it.</Body>
        <Body muted>Only your 24 words open it, so keep those on paper, apart from the file. Not included: the files your assets point to, chat keys, and Spaces and invitations kept by this phone’s own trust agent.</Body>
        <ErrorText error={error} />
        {note ? <Body>{note}</Body> : null}
        {made ? (
          <>
            <Body>{made.went === 'airdrop' ? 'The file was sent with AirDrop.' : made.went === 'files' ? 'The file was saved.' : 'The file was handed to the app you chose.'} It is called {made.name}.</Body>
            <Text style={{ color: t.fg, fontSize: 16, fontWeight: '600', marginBottom: 8 }}>Did you save it somewhere other than this phone?</Text>
            <Button label="Yes" busy={busy} onPress={() => void answer(true)} />
            <Button label="No, or I am not sure" kind="secondary" disabled={busy} onPress={() => void answer(false)} />
          </>
        ) : (
          <>
            <Text style={{ color: t.fg, fontSize: 15, fontWeight: '600', marginBottom: 8 }}>Choose a place that is not this phone: Google Drive, Dropbox, a USB drive or a computer.</Text>
            <Body muted>A copy that is only on this phone does not help if the phone is lost. A drive appears in the list once its app is on this phone and you are signed in to it.</Body>
            <Button label="Make a backup" busy={busy} onPress={() => void make()} />
          </>
        )}
        <Button label="Show my 24 words" kind="link" onPress={() => router.push('/phrase')} />
      </Card>
    </>
  );
}
