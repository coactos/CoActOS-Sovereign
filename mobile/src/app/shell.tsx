/** Device-shell onboarding: create, restore or unlock the identity, then land in the Lobby. */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'expo-router';
import { Choices, Opening, Words } from '../opening';
import { Button, ErrorText, Field, useTheme } from '../ui';
import { LockIcon, SparkIcon } from '../icons';
import { started } from '../getting-started';
import { terms } from '../terms';
import { restore } from '../backup';
import { UnlockWithWords } from '../unlock-with-words';
import { createIdentity, openAgent, request } from '../agent';
import { takeRestoredOrgs } from '../restored-orgs';
import { identityName } from '../shell-client';
import {
  BiometricError, afterPassphraseUnlock, biometricSupport, enrolledAgent, enrollBiometric,
  unlockWithBiometric, type BiometricSupport,
} from '../biometric';

export default function Shell() {
  const router = useRouter();
  const t = useTheme();
  const [name, setName] = useState('');
  const [passphrase, setPassphrase] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [identity, setIdentity] = useState<{ did: string | null; name: string | null } | null>(null);
  const [checking, setChecking] = useState(true);
  const [checkFailed, setCheckFailed] = useState<string | null>(null);
  /** True while this launch still has to unseal the agent (D-25). */
  const [locked, setLocked] = useState(false);
  /** The phone's own backup brought the data back, but never the key. */
  const [needsWords, setNeedsWords] = useState(false);
  const [bio, setBio] = useState<BiometricSupport>({ available: false, label: 'biometrics' });
  const [enrolled, setEnrolled] = useState<string | null>(null);
  const [offerEnroll, setOfferEnroll] = useState<string | null>(null);
  const [unlockedWith, setUnlockedWith] = useState<string | null>(null);

  const [creating, setCreating] = useState(false);

  const agentName = identityName.get() || identity?.name || '';

  /** Someone who just made their identity is shown around first. */
  const fresh = useRef(false);
  const goIn = () => router.replace((fresh.current ? '/welcome' : '/spaces') as never);

  // The identity lives in the embedded agent and persists; on every launch detect it, and note
  // that its seed is still **sealed** until the passphrase (or biometrics) unseals it.
  const check = useCallback(() => {
    setCheckFailed(null); setChecking(true);
    void (async () => {
      try {
        const [support, enrolledName] = [await biometricSupport(), enrolledAgent()];
        setBio(support);
        setEnrolled(enrolledName);
        const me = await request<{ did?: string; name?: string } | null>('vta.get', {});
        setNeedsWords(await restore.needsWords());
        if (me?.did) { setIdentity({ did: me.did, name: me.name ?? null }); setLocked(true); }
        else setIdentity(null);
        setChecking(false);
      } catch (e) {
        // Not knowing is not the same as having none: offering a new identity here could hide the one that is there.
        console.error('[shell] identity check failed:', e);
        setCheckFailed((e as Error).message);
      }
    })();
  }, []);
  useEffect(check, [check]);

  const create = async () => {
    setBusy(true); setError(null);
    try {
      const who = await createIdentity(name.trim(), passphrase);
      identityName.set(name.trim());
      started.begin();
      fresh.current = true;
      terms.accept();
      const next = afterPassphraseUnlock({
        name: who.name ?? name.trim(),
        passphrase,
        support: bio,
        enrolled: enrolledAgent(),
      });
      setUnlockedWith(next.unlockedWith);
      setOfferEnroll(next.offerEnroll);
      setLocked(false);
      if (!next.offerEnroll) goIn();
    }
    catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  };

  const openWith = async (who: string, secret: string) => {
    const out = await openAgent(who, secret);
    await takeRestoredOrgs().catch(() => { /* tried again at the next start */ });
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
      if (!next.offerEnroll) goIn();
    }
    catch (e) { setError(/wrong passphrase/i.test((e as Error).message) ? 'That is not the right passphrase. Please try again.' : (e as Error).message); }
    finally { setBusy(false); }
  };

  const unlockByBiometric = async () => {
    setBusy(true); setError(null);
    try {
      const got = await unlockWithBiometric();
      if (!got) return; // cancelled or not enrolled: they can type it instead
      setPassphrase(got.passphrase);
      const next = await openWith(got.name || agentName, got.passphrase);
      if (!next.offerEnroll) goIn();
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
      goIn();
    } catch (e) {
      setError(e instanceof BiometricError ? e.message : (e as Error).message);
    } finally { setBusy(false); }
  };

  if (checkFailed) {
    return (
      <Opening title="Something went wrong">
        <Words>The app could not check whether your identity is on this phone. Nothing was changed.</Words>
        <ErrorText error={checkFailed} />
        <Choices><Button full label="Try again" onPress={check} /></Choices>
      </Opening>
    );
  }

  if (checking) return <Opening title="CoActOS"><Words muted>Opening…</Words></Opening>;

  if (needsWords && identity) return <UnlockWithWords name={identity.name ?? ''} onSetAside={check} />;

  if (locked && identity && !offerEnroll) {
    const touch = bio.available && !!enrolled;
    return (
      <Opening title={agentName ? `Welcome back, ${agentName}` : 'Welcome back'}>
        <Words muted>Unlock CoActOS to open your organizations.</Words>
        {touch ? (
          <>
            <Choices><Button full label={`Unlock with ${bio.label}`} icon={<LockIcon color={t.onAccent} size={18} />} onPress={unlockByBiometric} busy={busy} /></Choices>
            <Words muted>or use your passphrase</Words>
          </>
        ) : null}
        <Field
          label="Passphrase"
          value={passphrase}
          onChangeText={setPassphrase}
          onSubmitEditing={() => { if (passphrase && !busy) void unlock(); }}
          secureTextEntry
          autoCapitalize="none"
          autoCorrect={false}
        />
        <ErrorText error={error} />
        <Choices>
          <Button
            full
            label="Unlock"
            icon={<LockIcon color={touch ? t.accent : t.onAccent} size={18} />}
            kind={touch ? 'secondary' : 'primary'}
            onPress={unlock}
            busy={busy}
            disabled={!passphrase}
          />
        </Choices>
        {bio.available && !enrolled ? <Words muted>After this you can turn on {bio.label} unlock.</Words> : null}
      </Opening>
    );
  }

  if (offerEnroll) {
    return (
      <Opening title={`Unlock with ${bio.label}?`}>
        <Words>Next time you can open CoActOS without typing your passphrase.</Words>
        <Words muted>Your passphrase is kept in this device’s secure storage. You can always type it instead, so you cannot be locked out if your {bio.label} changes.</Words>
        <ErrorText error={error} />
        <Choices>
          <Button full label={`Turn on ${bio.label} unlock`} icon={<LockIcon color={t.onAccent} size={18} />} onPress={enableBiometrics} busy={busy} />
          <Button
            full
            label="Not now"
            kind="secondary"
            onPress={() => { setOfferEnroll(null); setUnlockedWith(null); setLocked(false); goIn(); }}
          />
        </Choices>
      </Opening>
    );
  }

  if (!identity && !creating) {
    return (
      <Opening title="Welcome to CoActOS">
        <Words>There is no identity on this phone yet.</Words>
        <Choices>
          <Button full label="Create a new identity" icon={<SparkIcon color={t.onAccent} size={18} />} onPress={() => setCreating(true)} />
          <Button full label="I already have one" kind="secondary" onPress={() => router.push('/restore' as never)} />
        </Choices>
        <Words muted>If you used CoActOS on another phone, choose “I already have one”. A new identity would not be a member of your organizations.</Words>
      </Opening>
    );
  }

  if (!identity) {
    return (
      <Opening title="Set up your identity" onBack={busy ? undefined : () => { setCreating(false); setError(null); }}>
        <Words muted>Pick a name and a passphrase. These create your identity on this device, not on any server.</Words>
        <Field label="Your name" value={name} onChangeText={setName} autoCapitalize="words" maxLength={80} />
        <Field label="Passphrase" value={passphrase} onChangeText={setPassphrase} secureTextEntry autoCapitalize="none" autoCorrect={false} />
        <Words muted>By creating it you agree to the terms of use, which ask you to treat others well.</Words>
        <ErrorText error={error} />
        <Choices>
          <Button full label="Terms of use and privacy" kind="link" onPress={() => router.push('/terms' as never)} />
          <Button full label="Create my identity" icon={<SparkIcon color={t.onAccent} size={18} />} onPress={create} busy={busy} disabled={!name.trim() || !passphrase} /></Choices>
      </Opening>
    );
  }

  // The identity is already unsealed for this launch (and the handlers above route away on
  // unlock), so nothing more belongs on this screen — the app's home is the Lobby.
  return null;
}
