/** Profile (P4): your identity, agent names, profiles, claims and default profile. */
import { useCallback, useState } from 'react';
import { Text, View } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import { Body, Button, Card, ErrorText, Field, Screen, SectionTitle, shortDid, useTheme } from '../ui';
import { TopTabs } from '../tabs';
import { profile, type ProfileClaim, type ProfileRow, type RegisteredName } from '../profile';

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

  const reload = useCallback(() => {
    void (async () => {
      try {
        setMe(await profile.identity());
        setProfiles(await profile.listProfiles());
        setNames(await profile.listNames());
        setPending((await profile.syncStatus()).pending);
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

  return (
    <Screen title="Profile">
      <TopTabs active="profile" />
      {me ? (
        <Card>
          <Text style={{ color: t.fg, fontSize: 18, fontWeight: '600' }}>{me.name ?? 'Your identity'}</Text>
          {me.did ? <Text style={{ color: t.muted, fontSize: 12, marginTop: 4 }} selectable>{shortDid(me.did)}</Text> : null}
        </Card>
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
      <Field label="Register a name" value={nameToRegister} onChangeText={setNameToRegister} autoCapitalize="none" autoCorrect={false} />
      <Button label="Register (the coactos namespace)" kind="secondary" onPress={registerName} disabled={!nameToRegister.trim()} />
      <Body muted style={{ marginTop: 12, fontSize: 13 }}>Names are registered on your organization's utility server; profiles and claims stay under your control and are only disclosed when you choose.</Body>
      {pending ? <Body muted>A profile change is still syncing to the server.</Body> : null}

      <SectionTitle>This device</SectionTitle>
      <Button label="PersonalSpace" kind="secondary" onPress={() => router.push('/personal')} />
      <Button label="Show my recovery phrase" kind="secondary" onPress={() => router.push('/phrase')} />
      <Button label="Connect to an organization" kind="secondary" onPress={() => router.push('/shell')} />
      <Button label="Diagnostics" kind="link" onPress={() => router.push('/diagnostics')} />
      <Body muted style={{ fontSize: 12, marginTop: 8 }}>
        Your keys live in the embedded agent on this device, never on a server.
      </Body>
    </Screen>
  );
}
