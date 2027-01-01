/** Delete the identity: from every organization, and from this phone. */
import { useCallback, useState } from 'react';
import { useFocusEffect } from 'expo-router';
import { useBack } from '../go-back';
import { checkPassphrase, deleteFromPhone, leaveEverywhere, type Stuck } from '../delete-identity';
import { knownOrgs } from '../session';
import { Body, Button, Card, CardTitle, ErrorText, Field, Note, Screen } from '../ui';

export default function DeleteIdentity() {
  const back = useBack('/settings');
  const [orgs, setOrgs] = useState<string[]>([]);
  const [passphrase, setPassphrase] = useState('');
  const [stuck, setStuck] = useState<Stuck[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useFocusEffect(useCallback(() => { void knownOrgs().then((l) => setOrgs(l.map((o) => o.orgName))).catch(() => {}); }, []));

  const run = async (what: () => Promise<void>) => {
    setBusy(true); setError(null);
    try { await what(); } catch (e) { setError(/wrong passphrase/i.test((e as Error).message) ? 'That is not the right passphrase. Nothing was deleted.' : (e as Error).message); } finally { setBusy(false); }
  };
  const go = () => run(async () => {
    await checkPassphrase(passphrase);
    const left = await leaveEverywhere();
    if (left.length) setStuck(left);
    else await deleteFromPhone(passphrase);
  });

  if (stuck) {
    return (
      <Screen title="Not everywhere yet" onBack={busy ? undefined : () => setStuck(null)}>
        <Body>Your identity is still on this phone. You are out of your other organizations, but not of these:</Body>
        {stuck.map((s) => <Card key={s.url}><CardTitle>{s.orgName}</CardTitle><Note>{s.why}</Note></Card>)}
        <Body>If you delete your identity now, your name and what you wrote stay there, and only an admin there can remove you.</Body>
        <ErrorText error={error} />
        <Button full label="Try again" busy={busy} onPress={() => void go()} />
        <Button full label="Delete it from this phone anyway" kind="danger" busy={busy} onPress={() => void run(() => deleteFromPhone(passphrase))} />
      </Screen>
    );
  }
  return (
    <Screen title="Delete my identity" onBack={busy ? undefined : back}>
      <Body>This cannot be undone.</Body>
      <Card>
        <CardTitle>What is deleted</CardTitle>
        {orgs.length ? <Body>{`You leave ${orgs.join(', ')}. Your name, your card and everything you wrote in chats there are removed.`}</Body> : null}
        <Body style={{ marginBottom: 0 }}>Everything the app keeps on this phone goes: your identity and its keys, documents, profiles, skills and connections.</Body>
      </Card>
      <Card>
        <CardTitle>What stays</CardTitle>
        {orgs.length ? <Body>Tasks, decisions and shared documents stay in the organizations, under “Deleted member”. Decisions you signed keep your signature, and the membership record and texts written by others can still name you. A log with the times and addresses you signed in from is kept for one year.</Body> : null}
        <Body style={{ marginBottom: 0 }}>Backups you saved stay where you put them. With your 24 words they still open, so delete them too.</Body>
      </Card>
      <Field label="Your passphrase, to confirm" value={passphrase} onChangeText={setPassphrase} secureTextEntry autoCapitalize="none" autoCorrect={false} />
      <ErrorText error={error} />
      <Button full label="Delete my identity" kind="danger" busy={busy} disabled={!passphrase} onPress={() => void go()} />
      {busy ? <Note>Keep the app open until this is done.</Note> : null}
    </Screen>
  );
}
