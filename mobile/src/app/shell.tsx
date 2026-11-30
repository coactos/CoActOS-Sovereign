/** Device-shell onboarding: create (or unlock) the identity and connect to an org. */
import { useEffect, useState } from 'react';
import { View } from 'react-native';
import { useRouter } from 'expo-router';
import { Body, Button, Card, ErrorText, Field, Screen, SectionTitle } from '../ui';
import { openAgent, request } from '../agent';
import {
  BiometricError, afterPassphraseUnlock, biometricSupport, enrolledAgent, enrollBiometric, forgetBiometric,
  unlockWithBiometric, type BiometricSupport,
} from '../biometric';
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
  /** True while this launch still has to unseal the agent (D-25). */
  const [locked, setLocked] = useState(false);
  const [bio, setBio] = useState<BiometricSupport>({ available: false, label: 'biometrics' });
  const [enrolled, setEnrolled] = useState<string | null>(null);
  /** Set once unlocked, when we can offer one-touch unlock for next time. */
  const [offerEnroll, setOfferEnroll] = useState<string | null>(null);
  const [unlockedWith, setUnlockedWith] = useState<string | null>(null);

  /** What the agent is called on this device: the name its VTA was created with. */
  const rememberedName = (() => { try { return localStorage.getItem(NAME_KEY) ?? ''; } catch { return ''; } })();
  const agentName = rememberedName || identity?.name || '';

  // The identity lives in the embedded agent and persists. On every launch, detect
  // it — and note that its seed is still **sealed**: the agent is opened with the
  // passphrase (or, once enrolled, by biometrics releasing it from the OS keystore).
  useEffect(() => {
    void (async () => {
      try {
        const [support, enrolledName] = [await biometricSupport(), enrolledAgent()];
        setBio(support);
        setEnrolled(enrolledName);
        const me = await request<{ did?: string; name?: string } | null>('vta.get', {});
        if (me?.did) {
          setIdentity({ did: me.did, name: me.name ?? null });
          setLocked(true);
        }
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
      // The passphrase is in hand right now — the moment to offer one-touch unlock (D-25).
      const next = afterPassphraseUnlock({
        name: who.name ?? name.trim(),
        passphrase,
        support: bio,
        enrolled: enrolledAgent(),
      });
      setUnlockedWith(next.unlockedWith);
      setOfferEnroll(next.offerEnroll);
      setLocked(next.locked);
    }
    catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  };

  /**
   * Open the agent with a passphrase. The unlock has happened either way, so the lock comes
   * down first; the offer of one-touch unlock is the *next* screen (see
   * `afterPassphraseUnlock` — leaving the lock up here once made the app look bricked).
   */
  const openWith = async (who: string, secret: string) => {
    const out = await openAgent(who, secret);
    const next = afterPassphraseUnlock({
      name: who || out.name || agentName,
      passphrase: secret,
      support: bio,
      enrolled: enrolledAgent(),
    });
    setUnlockedWith(next.unlockedWith);
    setOfferEnroll(next.offerEnroll);
    setLocked(next.locked);
  };

  /** Unlock this launch by typing the passphrase (always available — D-25's base). */
  const unlock = async () => {
    setBusy(true); setError(null);
    try { await openWith(agentName, passphrase); }
    catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  };

  /** Unlock this launch with the device's biometrics: the OS releases the passphrase to us. */
  const unlockByBiometric = async () => {
    setBusy(true); setError(null);
    try {
      const got = await unlockWithBiometric();
      if (!got) return; // cancelled or not enrolled: they can type it instead
      setPassphrase(got.passphrase);
      await openWith(got.name || agentName, got.passphrase);
    } catch (e) {
      setError(e instanceof BiometricError ? e.message : (e as Error).message);
    } finally { setBusy(false); }
  };

  /** Turn on one-touch unlock, now that we have both the passphrase and a proof of who this is. */
  const enableBiometrics = async () => {
    if (!unlockedWith) return;
    setBusy(true); setError(null);
    try {
      const who = offerEnroll || agentName;
      await enrollBiometric(who, unlockedWith);
      setEnrolled(who);
      setOfferEnroll(null);
      setLocked(false);
    } catch (e) {
      setError(e instanceof BiometricError ? e.message : (e as Error).message);
    } finally { setBusy(false); }
  };

  /** Give up on it. The passphrase remains the way in. */
  const disableBiometrics = async () => {
    setBusy(true); setError(null);
    try { await forgetBiometric(); setEnrolled(null); }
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

  // The seed is sealed until this launch unseals it: type the passphrase, or let the OS
  // release it behind the biometrics (D-25).
  // An offer means the unlock already happened, so this screen must not be the one showing.
  if (locked && identity && !offerEnroll) {
    return (
      <Screen title="Unlock CoActOS">
        <Body muted>
          Your identity is on this device, and its key is still sealed. Unlock it to sign, chat and open your
          organizations.
        </Body>
        <ErrorText error={error} />
        {bio.available && enrolled ? (
          <Button label={`Unlock with ${bio.label}`} onPress={unlockByBiometric} busy={busy} />
        ) : null}
        <Field
          label="Passphrase"
          value={passphrase}
          onChangeText={setPassphrase}
          secureTextEntry
          autoCapitalize="none"
          autoCorrect={false}
        />
        <Button
          label="Unlock"
          kind={bio.available && enrolled ? 'secondary' : 'primary'}
          onPress={unlock}
          busy={busy}
          disabled={!passphrase}
        />
        {bio.available && !enrolled ? (
          <Body muted>You can turn on {bio.label} unlock after this, so later launches are one touch.</Body>
        ) : null}
      </Screen>
    );
  }

  if (offerEnroll) {
    return (
      <Screen title={`Unlock with ${bio.label}?`}>
        <Body>
          You are unlocked. Turn on one-touch unlock so the next launch does not ask for your passphrase? It is kept in
          this device’s secure storage (Keychain / Keystore) and released only by your biometrics — and typing it stays
          available, so changing your biometrics can never lock you out of your identity.
        </Body>
        <ErrorText error={error} />
        <Button label={`Turn on ${bio.label} unlock`} onPress={enableBiometrics} busy={busy} />
        <Button
          label="Not now"
          kind="link"
          onPress={() => { setOfferEnroll(null); setUnlockedWith(null); setLocked(false); }}
        />
      </Screen>
    );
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

      {bio.available ? (
        <Card>
          <Body>
            {enrolled
              ? `One-touch unlock is on, with ${bio.label}.`
              : `This device can unlock CoActOS with ${bio.label}.`}
          </Body>
          {enrolled ? (
            <Button label={`Turn off ${bio.label} unlock`} kind="link" onPress={disableBiometrics} busy={busy} />
          ) : (
            <Body muted style={{ fontSize: 12 }}>
              It is offered the next time you unlock with your passphrase — that passphrase is what protects your
              identity, and the biometrics only release it from this device’s secure storage.
            </Body>
          )}
        </Card>
      ) : null}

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