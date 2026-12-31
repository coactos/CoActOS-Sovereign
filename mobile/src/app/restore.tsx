/** Putting an identity back on a new phone: from a backup file, or from the 24 words and one organization's address. */
import { useState } from 'react';
import { Text } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { pickBackupFile, restore, type PickedFile } from '../backup';
import { findIdentity, orgAddress, organizationAt } from '../restore-rules';
import { takeRestoredOrgs } from '../restored-orgs';
import { identityName, shellClient } from '../shell-client';
import { Body, Button, Card, ErrorText, Field, Screen, SectionTitle, useTheme } from '../ui';

type Way = 'backup' | 'words';

export default function Restore() {
  const router = useRouter();
  const t = useTheme();
  // Straight to the file for someone whose phone put its own backup back (unlock-with-words.tsx).
  const straight = useLocalSearchParams<{ way?: string }>().way === 'backup';
  const [way, setWay] = useState<Way | null>(straight ? 'backup' : null);
  const [file, setFile] = useState<PickedFile | null>(null);
  const [words, setWords] = useState('');
  const [address, setAddress] = useState('');
  const [name, setName] = useState('');
  const [passphrase, setPassphrase] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const count = words.trim() ? words.trim().split(/\s+/).length : 0;
  const leave = () => { setWords(''); setPassphrase(''); setError(null); if (way && !straight) setWay(null); else router.replace('/shell'); };

  const pick = async () => {
    setError(null);
    try { const f = await pickBackupFile(); if (f) setFile(f); } catch (e) { setError((e as Error).message); }
  };

  const run = async () => {
    setBusy(true); setError(null);
    try {
      let who: string;
      if (way === 'backup') {
        ({ name: who } = await restore.fromBackup({ file: file!.data, mnemonic: words, passphrase }));
      } else {
        await restore.checkWords(words);
        const url = orgAddress(address);
        const api = shellClient().client(url);
        const { orgName } = await organizationAt(api, url);
        const found = await findIdentity(api, (ch) => restore.prove({ mnemonic: words, ...ch }), url, orgName);
        ({ name: who } = await restore.fromWords({ mnemonic: words, ...found, name: name.trim(), passphrase }));
      }
      // The identity is on this phone now. What follows can be done again later.
      setWords(''); setPassphrase('');
      identityName.set(who);
      shellClient().forgetTokens();
      await takeRestoredOrgs().catch(() => { /* taken over at the next start */ });
      if (way === 'words') await shellClient().signInTo(orgAddress(address)).catch(() => { /* its address can be entered again on the next screen */ });
      router.replace('/restored' as never);
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };

  if (!way) {
    return (
      <Screen title="I already have an identity" onBack={leave}>
        <Body>You need your 24 words. How would you like to bring your identity back?</Body>
        <Card>
          <Text style={{ color: t.fg, fontSize: 17, fontWeight: '600' }}>With a backup file</Text>
          <Body muted>Brings back your organizations, documents, skills, profiles and connections as they were when you made the backup.</Body>
          <Button label="Use a backup file" onPress={() => setWay('backup')} />
        </Card>
        <Card>
          <Text style={{ color: t.fg, fontSize: 17, fontWeight: '600' }}>With only the words</Text>
          <Body muted>Brings back your identity and your place in your organizations. Documents and connections that were only on your old phone do not come back.</Body>
          <Button label="Use only my words" kind="secondary" onPress={() => setWay('words')} />
        </Card>
        <OldPhone />
      </Screen>
    );
  }

  const ready = count === 24 && passphrase && (way === 'backup' ? file : address.trim() && name.trim());
  return (
    <Screen title={way === 'backup' ? 'Restore from a backup' : 'Restore with your words'} onBack={busy ? undefined : leave}>
      {way === 'backup' ? (
        <>
          <Body muted>Choose the backup file from wherever you saved it: a drive app such as Google Drive, a USB drive, or this phone. It is opened on this phone and sent nowhere.</Body>
          <Button label={file ? 'Choose another file' : 'Choose the backup file'} kind="secondary" onPress={() => void pick()} disabled={busy} />
          {file ? <Body>{file.name}</Body> : null}
        </>
      ) : null}
      <SectionTitle>Your 24 words</SectionTitle>
      <Field label="All 24 words, in order, with spaces between them" value={words} onChangeText={(v) => { setWords(v); setError(null); }}
        multiline autoCapitalize="none" autoCorrect={false} autoComplete="off" spellCheck={false} />
      <Body muted>{count === 24 ? '24 words.' : `${count} of 24 words.`} They stay on this phone. No organization gets them.</Body>
      {way === 'words' ? (
        <>
          <SectionTitle>One of your organizations</SectionTitle>
          <Body muted>Your words need an organization that knows you to find your identity. You can add the others afterwards.</Body>
          <Field label="Its address" value={address} onChangeText={setAddress} keyboardType="url" autoCapitalize="none" autoCorrect={false} placeholder="https://…" />
          <Field label="Your name" value={name} onChangeText={setName} autoCapitalize="words" maxLength={80} />
        </>
      ) : null}
      <SectionTitle>Unlocking this phone</SectionTitle>
      <Field label="A passphrase for the app on this phone" value={passphrase} onChangeText={setPassphrase} secureTextEntry autoCapitalize="none" autoCorrect={false} />
      <Body muted>It does not have to be the one from your old phone.</Body>
      <OldPhone />
      <ErrorText error={error} />
      <Button label="Restore my identity" onPress={() => void run()} busy={busy} disabled={!ready} />
      {busy ? <Body muted>Checking, then restoring. Keep the app open.</Body> : null}
    </Screen>
  );
}

function OldPhone() {
  return <Body muted>Your old phone is not signed out by this: whoever can unlock it can still act as you. If it was lost or stolen, tell the admins of your organizations.</Body>;
}
