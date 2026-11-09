/** Device-shell onboarding: create (or unlock) the identity in the embedded agent. */
import { useState } from 'react';
import { Body, Button, Card, ErrorText, Field, Screen } from '../ui';
import { openAgent } from '../agent';

export default function Shell() {
  const [name, setName] = useState('');
  const [passphrase, setPassphrase] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [identity, setIdentity] = useState<{ did: string | null; name: string | null } | null>(null);

  const create = async () => {
    setBusy(true); setError(null);
    try { setIdentity(await openAgent(name.trim(), passphrase)); }
    catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  };

  if (identity?.did) {
    return (
      <Screen title="Your identity">
        <Body>Your identity (a VTA) now lives in the embedded Node agent on this device — not on any server.</Body>
        <Card><Body>{identity.did}</Body><Body muted>Name: {identity.name ?? ''}</Body></Card>
        <Body muted>The rest of the CoActOS experience (organizations, decisions, chat) is being wired onto the trust stack next.</Body>
      </Screen>
    );
  }

  return (
    <Screen title="Set up your identity">
      <Body muted>
        Pick a name and a passphrase. These create your VTA in the embedded Node agent running the P2P Trust Stack on this device.
      </Body>
      <Field label="Your name" value={name} onChangeText={setName} autoCapitalize="words" maxLength={80} />
      <Field label="Passphrase" value={passphrase} onChangeText={setPassphrase} secureTextEntry autoCapitalize="none" autoCorrect={false} />
      <ErrorText error={error} />
      <Button label="Create my identity" onPress={create} busy={busy} disabled={!name.trim() || !passphrase} />
    </Screen>
  );
}