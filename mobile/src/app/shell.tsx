/** Device-shell onboarding: create (or unlock) the identity and connect to an org. */
import { useEffect, useState } from 'react';
import { View } from 'react-native';
import { useRouter } from 'expo-router';
import { Body, Button, Card, ErrorText, Field, Screen, SectionTitle } from '../ui';
import { openAgent, request } from '../agent';
import { shellClient, instances } from '../shell-client';
import { orgParam } from '../session';
import { QrScanner } from '../qr-scanner';

/** Remembers the agent name so a returning launch offers "unlock" instead of "create". */
const NAME_KEY = 'coactos-shell:identity-name';

export default function Shell() {
  const router = useRouter();
  const [name, setName] = useState('');
  const [passphrase, setPassphrase] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [identity, setIdentity] = useState<{ did: string | null; name: string | null } | null>(null);
  const [checking, setChecking] = useState(true);

  // The identity lives in the embedded agent and persists. On every launch, detect
  // it and go straight in — never ask a returning person to create a VTA again.
  useEffect(() => {
    void (async () => {
      try {
        const me = await request<{ did?: string; name?: string } | null>('vta.get', {});
        if (me?.did) setIdentity({ did: me.did, name: me.name ?? null });
      } catch { /* no identity yet */ }
      finally { setChecking(false); }
    })();
  }, []);

  const [url, setUrl] = useState('');
  const [connecting, setConnecting] = useState(false);
  const [connectErr, setConnectErr] = useState<string | null>(null);

  const [link, setLink] = useState('');
  const [preview, setPreview] = useState<{ kind: 'setup' | 'join'; instance: string; orgName: string } | null>(null);
  const [linkBusy, setLinkBusy] = useState(false);
  const [linkErr, setLinkErr] = useState<string | null>(null);
  const [scanning, setScanning] = useState(false);

  const create = async () => {
    setBusy(true); setError(null);
    try {
      const who = await openAgent(name.trim(), passphrase);
      try { localStorage.setItem(NAME_KEY, name.trim()); } catch { /* storage unavailable */ }
      const orgs = instances.list();
      // A new identity starts in the Lobby (Profile · Connections · Lobby — D-11);
      // organizations you join from here are reached through the Space that uses them.
      if (!orgs.length) { router.replace('/spaces'); return; }
      setIdentity(who);
    }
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
      instances.save({ url: base, orgName: me.org.name, role: me.isOrgAdmin ? 'founding_admin' : 'member', vtnDid: me.org.vtnDid ?? null });
      router.replace(`/org/${orgParam(base)}`);
    } catch (e) { setConnectErr((e as Error).message); }
    finally { setConnecting(false); }
  };

  const display = (identity?.name ?? name.trim()) || 'Person';

  const previewLinkFor = async (value: string) => {
    setLinkBusy(true); setLinkErr(null); setPreview(null);
    try { setPreview(await shellClient().linkPreview(value)); }
    catch (e) { setLinkErr((e as Error).message); }
    finally { setLinkBusy(false); }
  };
  const previewLink = () => previewLinkFor(link.trim());

  const confirmLink = async () => {
    if (!preview) return;
    setLinkBusy(true); setLinkErr(null);
    try {
      const out = await shellClient().useLink(link, display);
      instances.save({ url: out.instance, orgName: out.orgName, role: out.role, vtnDid: out.vtnDid ?? null });
      router.replace(`/org/${orgParam(out.instance)}`);
    } catch (e) { setLinkErr((e as Error).message); }
    finally { setLinkBusy(false); }
  };

  if (checking) {
    return <Screen title="CoActOS"><Body muted>Checking this device…</Body></Screen>;
  }

  if (!identity) {
    return (
      <Screen title="Set up your identity">
        <Body muted>Pick a name and a passphrase. These create your VTA in the embedded agent on this device — not on any server.</Body>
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

      {instances.list().length ? (
        <>
          <SectionTitle>Your organizations</SectionTitle>
          {instances.list().map((o) => (
            <Button key={o.url} label={o.orgName} kind="secondary" onPress={() => router.push(`/org/${orgParam(o.url)}`)} />
          ))}
        </>
      ) : null}

      <View style={{ marginTop: 16 }}>
        <Button label="Lobby" onPress={() => router.push('/spaces')} />
        <Button label="Profile" kind="secondary" onPress={() => router.push('/profile')} />
        <Button label="Connections" kind="secondary" onPress={() => router.push('/connections')} />
      </View>

      <Body muted>Scan a QR code from an organization’s setup page or an invitation, or paste the link below.</Body>
      {scanning
        ? <QrScanner onData={(text) => { setScanning(false); setLink(text); void previewLinkFor(text); }} onClose={() => setScanning(false)} />
        : <Button label="Scan a QR code" onPress={() => { setScanning(true); setLink(''); setLinkErr(null); setPreview(null); }} />}

      {!scanning && preview ? (
        <Card>
          <Body>{preview.orgName}</Body>
          <Body muted>You will {preview.kind === 'setup' ? 'set up this organization as its founding admin' : 'join this organization as a member'}, as {display}.</Body>
        </Card>
      ) : null}

      {!scanning ? (
        <>
          <Body muted style={{ marginTop: 12 }}>Or paste the link here:</Body>
          <Field label="Setup or invite link (coactos://…)" value={link} onChangeText={(v) => { setLink(v); setPreview(null); setLinkErr(null); }} autoCapitalize="none" autoCorrect={false} placeholder="coactos://join?…" />
          <ErrorText error={linkErr} />
          {preview
            ? <Button label={preview.kind === 'setup' ? 'Set up organization' : 'Join organization'} onPress={confirmLink} busy={linkBusy} />
            : <Button label="Continue" onPress={previewLink} busy={linkBusy} disabled={!link.trim()} />}
        </>
      ) : null}

      <Body muted>Already a member? Sign in at its instance URL and its screens open here using this device.</Body>
      <Field label="Organization instance URL" value={url} onChangeText={setUrl} keyboardType="url" autoCapitalize="none" autoCorrect={false} placeholder="https://…" />
      <ErrorText error={connectErr} />
      <Button label="Sign in" onPress={connect} busy={connecting} disabled={!url.trim()} />
    </Screen>
  );
}