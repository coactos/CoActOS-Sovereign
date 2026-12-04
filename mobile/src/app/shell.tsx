/** Device-shell onboarding: create (or unlock) the identity, then land in the Lobby. */
import { useEffect, useState } from 'react';
import { useRouter } from 'expo-router';
import { Body, Button, ErrorText, Field, Screen, useTheme } from '../ui';
import { CloseIcon, LockIcon, SparkIcon } from '../icons';
import { openAgent, request } from '../agent';
import {
  BiometricError, afterPassphraseUnlock, biometricSupport, enrolledAgent, enrollBiometric,
  unlockWithBiometric, type BiometricSupport,
} from '../biometric';

/** Remembers the agent name so a returning launch offers "unlock" instead of "create". */
const NAME_KEY = 'coactos-shell:identity-name';

export default function Shell() {
  const router = useRouter();
  const t = useTheme();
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
  const [offerEnroll, setOfferEnroll] = useState<string | null>(null);
  const [unlockedWith, setUnlockedWith] = useState<string | null>(null);

  const rememberedName = (() => { try { return localStorage.getItem(NAME_KEY) ?? ''; } catch { return ''; } })();
  const agentName = rememberedName || identity?.name || '';

  // The identity lives in the embedded agent and persists; on every launch detect it, and note
  // that its seed is still **sealed** until the passphrase (or biometrics) unseals it.
  useEffect(() => {
    void (async () => {
      try {
        const [support, enrolledName] = [await biometricSupport(), enrolledAgent()];
        setBio(support);
        setEnrolled(enrolledName);
        const me = await request<{ did?: string; name?: string } | null>('vta.get', {});
        if (me?.did) { setIdentity({ did: me.did, name: me.name ?? null }); setLocked(true); }
      } catch { /* no identity yet */ }
      finally { setChecking(false); }
    })();
  }, []);

  const create = async () => {
    setBusy(true); setError(null);
    try {
      const who = await openAgent(name.trim(), passphrase);
      try { localStorage.setItem(NAME_KEY, name.trim()); } catch { /* storage unavailable */ }
      const next = afterPassphraseUnlock({
        name: who.name ?? name.trim(),
        passphrase,
        support: bio,
        enrolled: enrolledAgent(),
      });
      setUnlockedWith(next.unlockedWith);
      setOfferEnroll(next.offerEnroll);
      setLocked(false);
      if (!next.offerEnroll) router.replace('/spaces');
    }
    catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  };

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
    return next;
  };

  const unlock = async () => {
    setBusy(true); setError(null);
    try {
      const next = await openWith(agentName, passphrase);
      if (!next.offerEnroll) router.replace('/spaces');
    }
    catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  };

  const unlockByBiometric = async () => {
    setBusy(true); setError(null);
    try {
      const got = await unlockWithBiometric();
      if (!got) return; // cancelled or not enrolled: they can type it instead
      setPassphrase(got.passphrase);
      const next = await openWith(got.name || agentName, got.passphrase);
      if (!next.offerEnroll) router.replace('/spaces');
    } catch (e) {
      setError(e instanceof BiometricError ? e.message : (e as Error).message);
    } finally { setBusy(false); }
  };

  const enableBiometrics = async () => {
    if (!unlockedWith) return;
    setBusy(true); setError(null);
    try {
      const who = offerEnroll || agentName;
      await enrollBiometric(who, unlockedWith);
      setEnrolled(who);
      setOfferEnroll(null);
      setLocked(false);
      router.replace('/spaces');
    } catch (e) {
      setError(e instanceof BiometricError ? e.message : (e as Error).message);
    } finally { setBusy(false); }
  };

  if (checking) {
    return <Screen title="CoActOS"><Body muted>Checking this device…</Body></Screen>;
  }

  if (locked && identity && !offerEnroll) {
    return (
      <Screen title="Unlock CoActOS">
        <Body muted>
          Your identity is on this device, and its key is still sealed. Unlock it to sign, chat and open your
          organizations.
        </Body>
        <ErrorText error={error} />
        {bio.available && enrolled ? (
          <Button label={`Unlock with ${bio.label}`} icon={<LockIcon color={t.onAccent} size={18} />} onPress={unlockByBiometric} busy={busy} />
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
          icon={<LockIcon color={bio.available && enrolled ? t.accent : t.onAccent} size={18} />}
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
          this device’s secure storage and released only by your biometrics — and typing it stays
          available, so changing your biometrics can never lock you out of your identity.
        </Body>
        <ErrorText error={error} />
        <Button label={`Turn on ${bio.label} unlock`} icon={<LockIcon color={t.onAccent} size={18} />} onPress={enableBiometrics} busy={busy} />
        <Button
          label="Not now"
          icon={<CloseIcon color={t.muted} size={15} />}
          kind="link"
          onPress={() => { setOfferEnroll(null); setUnlockedWith(null); setLocked(false); router.replace('/spaces'); }}
        />
      </Screen>
    );
  }

  if (!identity) {
    return (
      <Screen title="Set up your identity">
        <Body muted>Pick a name and a passphrase. These create your identity on this device — not on any server.</Body>
        <Field label="Your name" value={name} onChangeText={setName} autoCapitalize="words" maxLength={80} />
        <Field label="Passphrase" value={passphrase} onChangeText={setPassphrase} secureTextEntry autoCapitalize="none" autoCorrect={false} />
        <ErrorText error={error} />
        <Button label="Create my identity" icon={<SparkIcon color={t.onAccent} size={18} />} onPress={create} busy={busy} disabled={!name.trim() || !passphrase} />
      </Screen>
    );
  }

  // The identity is already unsealed for this launch (and the handlers above route away on
  // unlock), so nothing more belongs on this screen — the app's home is the Lobby.
  return null;
}
