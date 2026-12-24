/** The phone's own backup brought someone's data back without their key, which it never holds: ask for the 24 words. */
import { useState } from 'react';
import { useRouter } from 'expo-router';
import { restore } from './backup';
import { takeRestoredOrgs } from './restored-orgs';
import { identityName, instances, shellClient } from './shell-client';
import { Body, Button, ErrorText, Field, Screen, SectionTitle } from './ui';

export function UnlockWithWords({ name, onSetAside }: { name: string; onSetAside: () => void }) {
  const router = useRouter();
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
        <Body>Nobody can unlock this identity without the words, and nobody can look them up for you. If your old phone still works, you can see them there, under Profile.</Body>
        <Body>You can start over on this phone. The locked data is moved aside on this phone, not deleted, but the app does not show it any more. You will need a new invitation from each organization.</Body>
        <ErrorText error={error} />
        <Button label="Move it aside and start over" kind="secondary" busy={busy} onPress={() => void attempt(async () => { await restore.setAside(); onSetAside(); })} />
      </Screen>
    );
  }
  return (
    <Screen title={name ? `Welcome back, ${name}` : 'Welcome back'}>
      <Body>Your phone’s backup brought your documents, skills and connections back. It never holds the key to your identity, so this phone needs your 24 words to unlock them.</Body>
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
      <Button label="I do not have my words" kind="link" disabled={busy} onPress={() => { setNoWords(true); setError(null); }} />
    </Screen>
  );
}
