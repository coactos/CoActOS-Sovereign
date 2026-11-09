/** Device-shell onboarding: create (or unlock) the identity and connect to an org. */
import { useState } from 'react';
import { useRouter } from 'expo-router';
import { Body, Button, Card, ErrorText, Field, Screen } from '../ui';
import { openAgent } from '../agent';
import { shellClient, instances } from '../shell-client';
import { orgParam } from '../session';

export default function Shell() {
  const router = useRouter();
  const [name, setName] = useState('');
  const [passphrase, setPassphrase] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [identity, setIdentity] = useState<{ did: string | null; name: string | null } | null>(null);

  const [url, setUrl] = useState('');
  const [connecting, setConnecting] = useState(false);
  const [connectErr, setConnectErr] = useState<string | null>(null);

  const create = async () => {
    setBusy(true); setError(null);
    try { setIdentity(await openAgent(name.trim(), passphrase)); }
    catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  };

  const connect = async () => {
    setConnecting(true); setConnectErr(null);
    try {
      const c = shellClient();
      let base = url.trim().replace(/\/+$/, '');
      try { const u = new URL(base); if (u.pathname && u.pathname !== '/') base = u.origin; } catch { /* keep as typed */ }
      const token = await c.accessToken(base);
      const me = await c.client(base).me(token);
      instances.save({ url: base, orgName: me.org.name, role: me.isOrgAdmin ? 'founding_admin' : 'member' });
      router.replace(`/org/${orgParam(base)}`);
    } catch (e) { setConnectErr((e as Error).message); }
    finally { setConnecting(false); }
  };

  if (!identity) {
    return (
      <Screen title="Set up your identity">
        <Body muted>Pick a name and a passphrase. These create your VTA in the embedded Node agent running the P2P Trust Stack.</Body>
        <Field label="Your name" value={name} onChangeText={setName} autoCapitalize="words" maxLength={80} />
        <Field label="Passphrase" value={passphrase} onChangeText={setPassphrase} secureTextEntry autoCapitalize="none" autoCorrect={false} />
        <ErrorText error={error} />
        <Button label="Create my identity" onPress={create} busy={busy} disabled={!name.trim() || !passphrase} />
      </Screen>
    );
  }

  return (
    <Screen title="Your identity">
      <Body>Your identity (a VTA) now lives in the embedded Node agent on this device — not on any server.</Body>
      <Card><Body>{identity.did}</Body><Body muted>Name: {identity.name ?? ''}</Body></Card>
      <Body muted>Sign in to an organization you already belong to (its instance URL), and its screens open here using this device.</Body>
      <Field label="Organization instance URL" value={url} onChangeText={setUrl} keyboardType="url" autoCapitalize="none" autoCorrect={false} placeholder="https://…" />
      <ErrorText error={connectErr} />
      <Button label="Sign in" onPress={connect} busy={connecting} disabled={!url.trim()} />
    </Screen>
  );
}