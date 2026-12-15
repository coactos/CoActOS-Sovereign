/** Profile (P4): your identity, agent names, profiles, claims and default profile. */
import { useCallback, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import * as Clipboard from 'expo-clipboard';
import { Body, Button, Card, ErrorText, Field, SectionTitle, shortDid, useTheme } from '../ui';
import { InfoIcon, LinkIcon, LockIcon, ScanIcon } from '../icons';
import { TabScreen } from '../tabs';
import { profile, type ProfileClaim, type ProfileRow, type RegisteredName } from '../profile';
import { biometricSupport, enrolledAgent, forgetBiometric, type BiometricSupport } from '../biometric';
import { instances } from '../shell-client';
import { browserClient, IS_WEB } from '../session';
import { VERSION, type ProfileMirror } from '@coactos/client-core';

export default function Profile() {
  const t = useTheme();
  const router = useRouter();
  const [me, setMe] = useState<{ did?: string; name?: string | null } | null>(null);
  const [profiles, setProfiles] = useState<ProfileRow[]>([]);
  const [names, setNames] = useState<RegisteredName[]>([]);
  const [pending, setPending] = useState(false);
  const [openUuid, setOpenUuid] = useState<string | null>(null);
  const [claims, setClaims] = useState<ProfileClaim[]>([]);
  const [error, setError] = useState<string | null>(null);

  const [label, setLabel] = useState('');
  const [claimKey, setClaimKey] = useState('');
  const [claimValue, setClaimValue] = useState('');
  const [nameToRegister, setNameToRegister] = useState('');
  const [expandDid, setExpandDid] = useState(false);
  const [copied, setCopied] = useState(false);
  const [bio, setBio] = useState<BiometricSupport>({ available: false, label: 'biometrics' });
  const [enrolled, setEnrolled] = useState<string | null>(null);
  /** True once this device is signed into an organization — the server a name would be held by. */
  const [connected, setConnected] = useState(false);

  const reload = useCallback(() => {
    void (async () => {
      if (IS_WEB) return; // P3: profile mirrors to the server
      try {
        setMe(await profile.identity());
        setProfiles(await profile.listProfiles());
        setNames(await profile.listNames());
        setPending((await profile.syncStatus()).pending);
        setBio(await biometricSupport());
        setEnrolled(enrolledAgent());
        setConnected(instances.list().length > 0);
      } catch (e) { setError((e as Error).message); }
    })();
  }, []);
  useFocusEffect(reload);

  const openClaims = async (p: ProfileRow) => {
    setError(null);
    try { setOpenUuid(p.uuid); setClaims(await profile.claims(p.uuid)); }
    catch (e) { setError((e as Error).message); }
  };
  const refreshClaims = async (uuid: string) => {
    try { setClaims(await profile.claims(uuid)); } catch (e) { setError((e as Error).message); }
  };
  const createProfile = async () => {
    setError(null);
    try { await profile.createProfile({ label: label.trim() }); setLabel(''); reload(); }
    catch (e) { setError((e as Error).message); }
  };
  const makeDefault = async (p: ProfileRow) => {
    setError(null);
    try { await profile.updateProfile(p.uuid, { setDefault: true }); reload(); }
    catch (e) { setError((e as Error).message); }
  };
  const removeProfile = async (p: ProfileRow) => {
    setError(null);
    try { await profile.removeProfile(p.uuid); if (openUuid === p.uuid) setOpenUuid(null); reload(); }
    catch (e) { setError((e as Error).message); }
  };
  const addClaim = async () => {
    if (!openUuid) return;
    setError(null);
    try {
      await profile.addClaim({ profileUuid: openUuid, claimKey: claimKey.trim(), claimValue: claimValue.trim() || null });
      setClaimKey(''); setClaimValue(''); await refreshClaims(openUuid);
    } catch (e) { setError((e as Error).message); }
  };
  const removeClaim = async (c: ProfileClaim) => {
    setError(null);
    try { await profile.removeClaim(c.uuid); if (openUuid) await refreshClaims(openUuid); }
    catch (e) { setError((e as Error).message); }
  };
  const registerName = async () => {
    setError(null);
    try { await profile.registerName({ name: nameToRegister.trim(), namespace: 'coactos' }); setNameToRegister(''); reload(); }
    catch (e) { setError((e as Error).message); }
  };
  const revokeName = async (n: RegisteredName) => {
    setError(null);
    try { await profile.revokeName({ name: n.name, namespace: n.namespace }); reload(); }
    catch (e) { setError((e as Error).message); }
  };
  // P3: a linked browser reads the profile mirrored on its instance (same info, read-only).
  if (IS_WEB) return <WebProfile />;

  const disableBio = async () => {
    setError(null);
    try { await forgetBiometric(); setEnrolled(null); }
    catch (e) { setError((e as Error).message); }
  };

  return (
    <TabScreen active="profile" title="Profile">
      {me ? (
        <Pressable onPress={() => setExpandDid((v) => !v)} accessibilityRole="button" accessibilityLabel="Expand your identity DID">
          <Card>
            <Text style={{ color: t.fg, fontSize: 18, fontWeight: '600' }}>{me.name ?? 'Your identity'}</Text>
            {me.did
              ? expandDid
                ? <Text style={{ color: t.muted, fontSize: 12, marginTop: 4 }} selectable>{me.did}</Text>
                : <Text style={{ color: t.muted, fontSize: 12, marginTop: 4 }}>{shortDid(me.did)}</Text>
              : null}
            <Text style={{ color: t.accent, fontSize: 12, marginTop: 4 }}>{expandDid ? 'Tap to collapse' : 'Tap to show the full DID'}</Text>
          </Card>
        </Pressable>
      ) : null}
      {me?.did && expandDid ? (
        <Button
          label={copied ? 'Copied' : 'Copy DID'}
          icon={<LinkIcon color={t.accent} size={18} />}
          kind="secondary"
          onPress={() => { void Clipboard.setStringAsync(me.did!); setCopied(true); }}
        />
      ) : null}
      <ErrorText error={error} />

      <SectionTitle>Profiles &amp; claims</SectionTitle>
      {profiles.length === 0 ? <Body muted>No profiles yet.</Body> : null}
      {profiles.map((p) => (
        <Card key={p.uuid}>
          <Text style={{ color: t.fg, fontSize: 16, fontWeight: '600' }}>{p.label}{p.isDefault ? ' · default' : ''}</Text>
          <Text style={{ color: t.muted, fontSize: 12 }}>{p.visibility}{p.purpose ? ` · ${p.purpose}` : ''}</Text>
          <View style={{ flexDirection: 'row', gap: 16, marginTop: 8 }}>
            <Button label="Claims" kind="link" onPress={() => openClaims(p)} />
            {!p.isDefault ? <Button label="Make default" kind="link" onPress={() => makeDefault(p)} /> : null}
            <Button label="Remove" kind="link" onPress={() => removeProfile(p)} />
          </View>
          {openUuid === p.uuid ? (
            <View style={{ marginTop: 12 }}>
              {claims.length === 0 ? <Body muted>No claims.</Body> : null}
              {claims.map((c) => (
                <View key={c.uuid} style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                  <Text style={{ color: t.fg, flexShrink: 1 }} selectable>{c.claimKey}: {c.claimValue ?? '—'}</Text>
                  <Button label="Remove" kind="link" onPress={() => removeClaim(c)} />
                </View>
              ))}
              <Field label="Claim key" value={claimKey} onChangeText={setClaimKey} autoCapitalize="none" autoCorrect={false} />
              <Field label="Claim value" value={claimValue} onChangeText={setClaimValue} />
              <Button label="Add claim" kind="secondary" onPress={addClaim} disabled={!claimKey.trim()} />
            </View>
          ) : null}
        </Card>
      ))}
      <Field label="New profile label" value={label} onChangeText={setLabel} />
      <Button label="Create profile" onPress={createProfile} disabled={!label.trim()} />

      <SectionTitle>Agent names</SectionTitle>
      <Body muted style={{ fontSize: 13 }}>
        An agent name is registered with your organization — it lets people find you by name instead of a long address,
        and you can revoke it at any time. Profiles and claims stay under your control and are only disclosed when you
        choose.
      </Body>
      {names.length === 0 ? <Body muted>No names registered.</Body> : null}
      {names.map((n) => (
        <Card key={`${n.namespace}:${n.name}`}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
            <View>
              <Text style={{ color: t.fg }}>{n.name}</Text>
              <Text style={{ color: t.muted, fontSize: 12 }}>{n.namespace}</Text>
            </View>
            <Button label="Revoke" kind="link" onPress={() => revokeName(n)} />
          </View>
        </Card>
      ))}
      {connected ? (
        <>
          <Field label="Register a name" value={nameToRegister} onChangeText={setNameToRegister} autoCapitalize="none" autoCorrect={false} />
          <Button label="Register (the coactos namespace)" kind="secondary" onPress={registerName} disabled={!nameToRegister.trim()} />
        </>
      ) : (
        <Body muted style={{ fontSize: 13 }}>
          Connect to an organization first — that is where your name is held.
        </Body>
      )}
      {pending ? <Body muted>A profile change is still syncing to the server.</Body> : null}

      <SectionTitle>This device</SectionTitle>
      {bio.available ? (
        <Card>
          <Body>
            {enrolled
              ? `One-touch unlock is on, with ${bio.label}.`
              : `This device can unlock CoActOS with ${bio.label}.`}
          </Body>
          {enrolled ? (
            <Button label={`Turn off ${bio.label} unlock`} kind="secondary" onPress={disableBio} />
          ) : (
            <Body muted style={{ fontSize: 12 }}>
              It is offered the next time you unlock with your passphrase — that passphrase is what protects your
              identity, and the biometrics only release it from this device’s secure storage.
            </Body>
          )}
        </Card>
      ) : null}
      <Button label="Show my recovery phrase" kind="secondary" icon={<LockIcon color={t.accent} size={18} />} onPress={() => router.push('/phrase')} />
      <Button label="Connect to an organization" kind="secondary" icon={<LinkIcon color={t.accent} size={18} />} onPress={() => router.push('/connect-org')} />
      <Button label="Scan a code" kind="secondary" icon={<ScanIcon color={t.accent} size={18} />} onPress={() => router.push('/add')} />
      <Button label="Diagnostics" kind="link" icon={<InfoIcon color={t.muted} size={16} />} onPress={() => router.push('/diagnostics')} />
      <Body muted style={{ fontSize: 12, marginTop: 8 }}>
        Your keys live in the embedded agent on this device, never on a server.
      </Body>
      <Body muted style={{ fontSize: 12 }}>CoActOS {VERSION}</Body>
    </TabScreen>
  );
}

/** The Profile page for a linked browser: the same identity, profiles, claims and names, read-only. */
function WebProfile() {
  const t = useTheme();
  const [prof, setProf] = useState<ProfileMirror | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [expandDid, setExpandDid] = useState(false);
  const [copied, setCopied] = useState(false);
  useFocusEffect(useCallback(() => {
    void (async () => {
      try {
        const c = await browserClient();
        setProf((await c.api.myProfile(await c.accessToken())).profile);
      } catch (e) { setError((e as Error).message); }
    })();
  }, []));

  if (!prof) {
    return (
      <TabScreen active="profile" title="Profile">
        <ErrorText error={error} />
        <Body muted>Loading your profile…</Body>
      </TabScreen>
    );
  }

  return (
    <TabScreen active="profile" title="Profile">
      <ErrorText error={error} />
      <Pressable onPress={() => setExpandDid((v) => !v)} accessibilityRole="button" accessibilityLabel="Expand your identity DID">
        <Card>
          <Text style={{ color: t.fg, fontSize: 18, fontWeight: '600' }}>{prof.displayName || 'Your identity'}</Text>
          {expandDid
            ? <Text style={{ color: t.muted, fontSize: 12, marginTop: 4 }} selectable>{prof.did}</Text>
            : <Text style={{ color: t.muted, fontSize: 12, marginTop: 4 }}>{shortDid(prof.did)}</Text>}
          <Text style={{ color: t.accent, fontSize: 12, marginTop: 4 }}>{expandDid ? 'Tap to collapse' : 'Tap to show the full DID'}</Text>
        </Card>
      </Pressable>
      {expandDid ? (
        <Button label={copied ? 'Copied' : 'Copy DID'} icon={<LinkIcon color={t.accent} size={18} />} kind="secondary"
          onPress={() => { void Clipboard.setStringAsync(prof.did); setCopied(true); }} />
      ) : null}

      <SectionTitle>Profiles &amp; claims</SectionTitle>
      {prof.profiles.length === 0 ? <Body muted>No profiles yet.</Body> : null}
      {prof.profiles.map((p) => (
        <Card key={p.uuid}>
          <Text style={{ color: t.fg, fontSize: 16, fontWeight: '600' }}>{p.label}{p.isDefault ? ' · default' : ''}</Text>
          <Text style={{ color: t.muted, fontSize: 12 }}>{p.visibility}{p.purpose ? ` · ${p.purpose}` : ''}</Text>
          {p.claims.map((c) => (
            <Text key={c.uuid} style={{ color: t.muted, fontSize: 13, marginTop: 4 }} selectable>
              {c.claimKey}: {c.claimValue ?? '—'}
            </Text>
          ))}
        </Card>
      ))}

      <SectionTitle>Agent names</SectionTitle>
      {prof.names.length === 0 ? <Body muted>No names registered.</Body> : null}
      {prof.names.map((n) => (
        <Card key={`${n.namespace}:${n.name}`}>
          <Text style={{ color: t.fg }}>{n.name}</Text>
          <Text style={{ color: t.muted, fontSize: 12 }}>{n.namespace}</Text>
        </Card>
      ))}

      <Body muted style={{ fontSize: 12, marginTop: 12 }}>
        Profiles, claims and names are managed on your phone, where your keys live. They are mirrored here so the web
        shows the same Profile.
      </Body>
      <Body muted style={{ fontSize: 12 }}>CoActOS {VERSION}</Body>
    </TabScreen>
  );
}
