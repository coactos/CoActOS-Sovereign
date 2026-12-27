/** Choosing the profile an organization gets, with exactly what it is sent. */
import { useCallback, useState } from 'react';
import { Text, View } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import { isShared, profileFor, sharedProfile, type EarlierProfile, type SharedProfile } from '@coactos/client-core';
import { sameOrg } from './org-skills';
import { profileChoice, type ProfileSyncState } from './personal-space';
import { profile, type ProfileClaim, type ProfileRow } from './profile';
import { orgProfileOf } from './org-profile';
import { syncProfiles } from './profile-sync';
import { Body, Button, Card, CardTitle, ErrorText, Segmented, useTheme } from './ui';

/** A profile as an organization's members see it. */
export function SharedProfileView({ profile: p }: { profile: SharedProfile }) {
  const t = useTheme();
  return (
    <View>
      <Text style={{ color: t.fg, fontSize: 16, fontWeight: '600' }}>{p.label}</Text>
      {p.purpose ? <Text style={{ color: t.muted, fontSize: 14 }}>{p.purpose}</Text> : null}
      {p.details.map((d) => <Text key={d.key} style={{ color: t.fg, fontSize: 14, marginTop: 4 }} selectable>{d.key}: {d.value}</Text>)}
    </View>
  );
}

/** Copies an earlier app sent that have no original on this phone. Only the person can see them. */
export function EarlierProfiles({ earlier, org }: { earlier: EarlierProfile[]; org: string }) {
  if (!earlier.length) return null;
  return (
    <Card>
      <Body muted>{org} still holds {earlier.length === 1 ? 'a copy of a profile' : 'copies of profiles'} from an earlier version of the app. The original is not on your phone, so it was kept. Only you can see it.</Body>
      {earlier.map((e, i) => <SharedProfileView key={e.uuid || i} profile={e} />)}
    </Card>
  );
}

/** `here` is on the Profile tab, where the profiles themselves are. */
export function ProfileChoice({ org, orgName, here, onSent }: { org: string; orgName: string; here?: boolean; onSent?: () => void }) {
  const t = useTheme();
  const router = useRouter();
  const [profiles, setProfiles] = useState<ProfileRow[] | null>(null);
  const [details, setDetails] = useState<Record<string, ProfileClaim[]>>({});
  const [chosen, setChosen] = useState<string | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [sync, setSync] = useState<ProfileSyncState | null>(null);
  const [earlier, setEarlier] = useState<EarlierProfile[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const [list, choices, state] = await Promise.all([profile.listProfiles(), profileChoice.list(), profileChoice.syncState()]);
    const claims = await Promise.all(list.map(async (p) => [p.uuid, await profile.claims(p.uuid)] as const));
    setProfiles(list); setDetails(Object.fromEntries(claims));
    setChosen(choices.find((c) => sameOrg(c.org, org))?.profileUuid ?? null);
    setSync(state.find((s) => sameOrg(s.org, org)) ?? null);
  }, [org]);

  useFocusEffect(useCallback(() => {
    void (async () => {
      try { await load(); await syncProfiles(); await load(); } catch (e) { setError((e as Error).message); return; }
      // Offline, there is nothing to say about earlier copies.
      try { setEarlier((await orgProfileOf(org)).earlier); } catch { /* shown as waiting below */ }
    })();
  }, [load, org]));

  const choose = async (uuid: string | null) => {
    setBusy(true); setError(null);
    try { await profileChoice.choose(org, uuid); setPicked(null); await load(); await syncProfiles(); await load(); onSent?.(); }
    catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };

  if (!profiles) return <ErrorText error={error} />;
  const now = profileFor(profiles, chosen);
  const shown = profiles.find((p) => p.uuid === picked) ?? now?.profile ?? null;
  const changing = shown !== null && shown.uuid !== now?.profile.uuid;
  const all = shown ? details[shown.uuid] ?? [] : [];
  const kept = all.filter((d) => !isShared(d)).length;
  const pending = sync !== null && (sync.accepted < sync.revision || sync.error !== null);

  return (
    <Card>
      <View style={{ marginBottom: 10 }}><CardTitle>{`Profile for ${orgName}`}</CardTitle></View>
      <ErrorText error={error} />
      {profiles.length === 0 ? <Body muted>You have no profile yet, so nothing is sent. Create one to show it here.</Body> : null}
      {profiles.length > 0 && !now ? <Body>Choose the profile {orgName} gets. Until you do, nothing is sent.</Body> : null}
      {profiles.length > 0 ? (
        <Segmented label="Profile" hideLabel value={shown?.uuid ?? ''} onChange={setPicked}
          options={profiles.map((p) => [p.uuid, `${p.label}${p.isDefault ? ' (default)' : ''}`] as [string, string])} />
      ) : null}
      {shown ? (
        <>
          <Body muted>{changing ? `If you choose this, ${orgName} gets exactly this, and every member can see it:` : `${orgName} gets exactly this, and every member can see it:`}</Body>
          <SharedProfileView profile={sharedProfile(shown, all)} />
          <Text style={{ color: t.muted, fontSize: 14, marginTop: 8 }}>
            {kept ? `${kept} private detail${kept === 1 ? ' stays' : 's stay'} on this phone.` : 'This profile has no private details.'} Your other profiles are not sent.
          </Text>
        </>
      ) : null}
      {changing ? (
        <>
          <Button label={`Use “${shown.label}” here`} busy={busy} onPress={() => void choose(shown.uuid)} />
          <Button label="Cancel" kind="ghost" onPress={() => setPicked(null)} />
        </>
      ) : now ? (
        <>
          <Text style={{ color: sync?.error ? t.danger : t.muted, fontSize: 14, marginTop: 8 }}>
            {pending || !sync ? `Waiting to be updated. The app keeps trying.${sync?.error ? ` (${sync.error})` : ''}` : 'Up to date.'}
            {now.chosen ? '' : ' This is your default profile; if you change your default, this changes too.'}
          </Text>
          {now.chosen ? <Button label="Use my default profile" kind="link" busy={busy} onPress={() => void choose(null)} /> : null}
        </>
      ) : null}
      <EarlierProfiles earlier={earlier} org={orgName} />
      {here ? null : <Button label="Edit my profiles" kind="link" onPress={() => router.push('/profile' as never)} />}
    </Card>
  );
}
