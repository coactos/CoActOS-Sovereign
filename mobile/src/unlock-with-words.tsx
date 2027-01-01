/** The phone's own backup brought someone's data back without their key, which it never holds: ask for the 24 words. */
import { useState } from 'react';
import { Text } from 'react-native';
import { useRouter } from 'expo-router';
import { restore } from './backup';
import { takeRestoredOrgs } from './restored-orgs';
import { identityName, instances, shellClient } from './shell-client';
import { Body, Button, Card, ErrorText, Field, Screen, SectionTitle, useTheme } from './ui';

export function UnlockWithWords({ name, onSetAside }: { name: string; onSetAside: () => void }) {
  const router = useRouter();
  const t = useTheme();
  const [here, setHere] = useState(false);
  const [words, setWords] = useState('');
  const [passphrase, setPassphrase] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [noWords, setNoWords] = useState(false);
  const count = words.trim() ? words.trim().split(/\s+/).length : 0;

  const attempt = async (fn: () => Promise<void>) => {
    setBusy(true); setError(null);
    try { await fn(); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };
  const unlock = () => attempt(async () => {
    const { name: who } = await restore.unlock({ mnemonic: words, passphrase });
    // The identity is unlocked now. What follows can be done again later.
    setWords(''); setPassphrase('');
    identityName.set(who);
    shellClient().forgetTokens();
    await takeRestoredOrgs().catch(() => { /* taken over at the next start */ });
    // Its name and what the person is there; one that cannot be reached keeps its address as its name.
    await Promise.allSettled(instances.list().map((o) => shellClient().signInTo(o.url)));
    router.replace('/restored' as never);
  });

  if (noWords) {
    return (
      <Screen title="Without your 24 words" onBack={busy ? undefined : () => { setNoWords(false); setError(null); }}>
        <Body>Nobody can unlock this identity without the words, and nobody can look them up for you. If your old phone still works, you can see them there: open Profile, then Settings.</Body>
        <Body>You can start over on this phone. The locked data is moved aside on this phone, not deleted, but the app does not show it any more. You will need a new invitation from each organization.</Body>
        <ErrorText error={error} />
        <Button label="Move it aside and start over" kind="secondary" busy={busy} onPress={() => void attempt(async () => { await restore.setAside(); onSetAside(); })} />
      </Screen>
    );
  }
  if (!here) {
    return (
      <Screen title={name ? `Welcome back, ${name}` : 'Welcome back'}>
        <Body>Your phone put back some of your data from its own automatic backup. It can be older than a backup you made yourself. Which one do you want to use? You need your 24 words for both.</Body>
        <Card>
          <Text style={{ color: t.fg, fontSize: 17, fontWeight: '600' }}>A backup file you saved</Text>
          <Body muted>Brings back everything as it was when you made the file: your organizations, documents, skills, profiles and connections.</Body>
          <Button label="Use my backup file" onPress={() => router.push('/restore?way=backup' as never)} />
        </Card>
        <Card>
          <Text style={{ color: t.fg, fontSize: 17, fontWeight: '600' }}>What your phone put back</Text>
          <Body muted>Documents, skills and connections. Your profiles and some organizations can be missing. You can add organizations again by their address.</Body>
          <Button label="Use what is on this phone" kind="secondary" onPress={() => setHere(true)} />
        </Card>
        <Button label="I do not have my words" kind="link" onPress={() => { setNoWords(true); setError(null); }} />
      </Screen>
    );
  }
  return (
    <Screen title="Unlock what is on this phone" onBack={busy ? undefined : () => { setHere(false); setWords(''); setPassphrase(''); setError(null); }}>
      <Body>Your phone’s own backup never holds the key to your identity, so this phone needs your 24 words to unlock your data.</Body>
      <SectionTitle>Your 24 words</SectionTitle>
      <Field label="All 24 words, in order, with spaces between them" value={words} onChangeText={(v) => { setWords(v); setError(null); }}
        multiline autoCapitalize="none" autoCorrect={false} autoComplete="off" spellCheck={false} />
      <Body muted>{count === 24 ? '24 words.' : `${count} of 24 words.`} They stay on this phone. No organization gets them.</Body>
      <SectionTitle>Unlocking this phone</SectionTitle>
      <Field label="A passphrase for the app on this phone" value={passphrase} onChangeText={setPassphrase} secureTextEntry autoCapitalize="none" autoCorrect={false} />
      <Body muted>It does not have to be the one you had before.</Body>
      <ErrorText error={error} />
      <Button label="Unlock my identity" onPress={() => void unlock()} busy={busy} disabled={count !== 24 || !passphrase} />
      {busy ? <Body muted>Checking your words, then unlocking. Keep the app open.</Body> : null}
    </Screen>
  );
}
