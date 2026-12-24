/** Profile (P4): your identity, your profiles, which details each one shares, and the default. */
import { useCallback, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import * as Clipboard from 'expo-clipboard';
import { Actions, Body, Button, Card, Checkbox, ErrorText, Field, SectionTitle, Segmented, shortDid, useTheme } from '../ui';
import { DocumentIcon, InfoIcon, LinkIcon, LockIcon, ScanIcon } from '../icons';
import { TabScreen } from '../tabs';
import { profile, type ProfileClaim, type ProfileRow } from '../profile';
import { EarlierProfiles, SharedProfileView } from '../profile-choice';
import { profileChoice } from '../personal-space';
import { profileWaiting, syncProfiles } from '../profile-sync';
import { sameOrg } from '../org-skills';
import { biometricSupport, enrolledAgent, forgetBiometric, type BiometricSupport } from '../biometric';
import { browserClient, IS_WEB, knownOrgs } from '../session';
import { isPayDetail, isShared, PAY_SERVICES, payDetailKey, payLink, profileFor, VERSION, type MyOrgProfile } from '@coactos/client-core';

export default function Profile() {
  const t = useTheme();
  const router = useRouter();
  const [me, setMe] = useState<{ did?: string; name?: string | null } | null>(null);
  const [profiles, setProfiles] = useState<ProfileRow[]>([]);
  const [pending, setPending] = useState(false);
  const [openUuid, setOpenUuid] = useState<string | null>(null);
  const [claims, setClaims] = useState<ProfileClaim[]>([]);
  const [error, setError] = useState<string | null>(null);

  const [label, setLabel] = useState('');
  const [claimKey, setClaimKey] = useState('');
  const [claimValue, setClaimValue] = useState('');
  const [usedBy, setUsedBy] = useState<Record<string, string[]>>({});
  const [editing, setEditing] = useState<{ uuid: string; label: string; purpose: string } | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const [editClaim, setEditClaim] = useState<{ uuid: string; value: string } | null>(null);
  const [expandDid, setExpandDid] = useState(false);
  const [copied, setCopied] = useState(false);
  const [bio, setBio] = useState<BiometricSupport>({ available: false, label: 'biometrics' });
  const [enrolled, setEnrolled] = useState<string | null>(null);

  const reload = useCallback(() => {
    void (async () => {
      if (IS_WEB) return;
      try {
        setMe(await profile.identity());
        setProfiles(await profile.listProfiles());
        setPending(profileWaiting());
        setBio(await biometricSupport());
        setEnrolled(enrolledAgent());
        // Which organizations get which profile, so that a change says who will see it.
        const [list, orgs, choices] = await Promise.all([profile.listProfiles(), knownOrgs(), profileChoice.list()]);
        const by: Record<string, string[]> = {};
        for (const o of orgs) {
          const pick = profileFor(list, choices.find((c) => sameOrg(c.org, o.url))?.profileUuid ?? null);
          if (pick) (by[pick.profile.uuid] ??= []).push(o.orgName);
        }
        setUsedBy(by);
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
  /** Run a change, show the result, and send it to the organizations that get this profile. */
  const change = async (fn: () => Promise<unknown>): Promise<boolean> => {
    setError(null);
    try {
      await fn();
      reload();
      if (openUuid && (await profile.listProfiles()).some((p) => p.uuid === openUuid)) await refreshClaims(openUuid);
      void syncProfiles().then(() => setPending(profileWaiting()));
      return true;
    } catch (e) { setError((e as Error).message); return false; }
  };
  const createProfile = () => change(async () => { await profile.createProfile({ label: label.trim() }); setLabel(''); });
  const saveProfile = (e: NonNullable<typeof editing>) => change(async () => {
    await profile.updateProfile(e.uuid, { label: e.label.trim(), purpose: e.purpose.trim() || null }); setEditing(null);
  });
  const removeProfile = (p: ProfileRow) => change(async () => {
    await profile.removeProfile(p.uuid); setRemoving(null);
    if (openUuid === p.uuid) setOpenUuid(null);
  });
  const addClaim = () => change(async () => {
    if (!openUuid) return;
    // Private until the person says otherwise.
    await profile.addClaim({ profileUuid: openUuid, claimKey: claimKey.trim(), claimValue: claimValue.trim() || null, disclosure: 'discretionary' });
    setClaimKey(''); setClaimValue('');
  });
  const addPayLink = async (service: string, typed: string) => {
    const link = payLink(service, typed);
    if (!openUuid || !link) return false;
    return change(async () => {
      const key = payDetailKey(link.service);
      const had = claims.find((c) => c.claimKey === key);
      if (had) await profile.updateClaim(had.uuid, { claimValue: link.url, disclosure: 'always' });
      else await profile.addClaim({ profileUuid: openUuid, claimKey: key, claimValue: link.url, disclosure: 'always' });
    });
  };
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
                ? <Text style={{ color: t.muted, fontSize: 14, marginTop: 4 }} selectable>{me.did}</Text>
                : <Text style={{ color: t.muted, fontSize: 14, marginTop: 4 }}>{shortDid(me.did)}</Text>
              : null}
            <Text style={{ color: t.accent, fontSize: 14, marginTop: 4 }}>{expandDid ? 'Tap to collapse' : 'Tap to show the full DID'}</Text>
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

      <SectionTitle>Your profiles</SectionTitle>
      <Body muted>Each organization gets one of these: your default, unless you choose another for it. Details are private unless you share them.</Body>
      {profiles.length === 0 ? <Body muted>No profiles yet.</Body> : null}
      {profiles.map((p) => (
        <Card key={p.uuid}>
          {editing?.uuid === p.uuid ? (
            <>
              <Field label="Profile name" value={editing.label} onChangeText={(v) => setEditing({ ...editing, label: v })} maxLength={200} />
              <Field label="About (optional)" value={editing.purpose} onChangeText={(v) => setEditing({ ...editing, purpose: v })} maxLength={1000} />
              <Body muted style={{ fontSize: 14 }}>The name and this text are shown to organizations that get this profile.</Body>
              <Button label="Save" onPress={() => void saveProfile(editing)} disabled={!editing.label.trim()} />
              <Button label="Cancel" kind="ghost" onPress={() => setEditing(null)} />
            </>
          ) : (
            <>
              <Text style={{ color: t.fg, fontSize: 16, fontWeight: '600' }}>{p.label}{p.isDefault ? ' · default' : ''}</Text>
              {p.purpose ? <Text style={{ color: t.muted, fontSize: 14 }}>{p.purpose}</Text> : null}
              <Text style={{ color: t.muted, fontSize: 14 }}>{usedBy[p.uuid]?.length ? `Shown to ${usedBy[p.uuid].join(', ')}` : 'Not shown to any organization'}</Text>
              <Actions>
                <Button label="Details" kind="link" onPress={() => (openUuid === p.uuid ? setOpenUuid(null) : void openClaims(p))} />
                <Button label="Edit" kind="link" onPress={() => setEditing({ uuid: p.uuid, label: p.label, purpose: p.purpose ?? '' })} />
                {!p.isDefault ? <Button label="Make default" kind="link" onPress={() => void change(() => profile.updateProfile(p.uuid, { setDefault: true }))} /> : null}
                {removing === p.uuid ? null : <Button label="Remove" kind="link" onPress={() => setRemoving(p.uuid)} />}
              </Actions>
              {removing === p.uuid ? (
                <>
                  <Body muted>{usedBy[p.uuid]?.length ? `${usedBy[p.uuid].join(', ')} will get your default profile instead. ` : ''}This cannot be undone.</Body>
                  <Button label="Remove this profile" kind="secondary" onPress={() => void removeProfile(p)} />
                  <Button label="Keep it" kind="ghost" onPress={() => setRemoving(null)} />
                </>
              ) : null}
            </>
          )}
          {openUuid === p.uuid ? (
            <View style={{ marginTop: 12 }}>
              {claims.length === 0 ? <Body muted>No details yet.</Body> : null}
              {claims.map((c) => (
                <View key={c.uuid} style={{ marginBottom: 8 }}>
                  {editClaim?.uuid === c.uuid ? (
                    <>
                      <Field label={c.claimKey} value={editClaim.value} onChangeText={(value) => setEditClaim({ uuid: c.uuid, value })} />
                      <Button label="Save" kind="secondary" onPress={() => void change(async () => { await profile.updateClaim(c.uuid, { claimValue: editClaim.value.trim() || null }); setEditClaim(null); })} />
                    </>
                  ) : <Text style={{ color: t.fg }} selectable>{c.claimKey}: {c.claimValue ?? '—'}</Text>}
                  <Checkbox label={isShared(c) ? 'Shared' : 'Private'} checked={isShared(c)}
                    onChange={(on) => void change(() => profile.updateClaim(c.uuid, { disclosure: on ? 'always' : 'discretionary' }))} />
                  <Actions>
                    <Button label="Edit" kind="link" onPress={() => setEditClaim({ uuid: c.uuid, value: c.claimValue ?? '' })} />
                    <Button label="Remove" kind="link" onPress={() => void change(() => profile.removeClaim(c.uuid))} />
                  </Actions>
                </View>
              ))}
              {usedBy[p.uuid]?.length ? <Body muted style={{ fontSize: 14 }}>What you share here goes to {usedBy[p.uuid].join(', ')} at once.</Body> : null}
              <Field label="New detail (for example, role)" value={claimKey} onChangeText={setClaimKey} />
              <Field label="What it says" value={claimValue} onChangeText={setClaimValue} />
              <Button label="Add detail" kind="secondary" onPress={() => void addClaim()} disabled={!claimKey.trim() || isPayDetail({ key: claimKey.trim() })} />
              <View style={{ marginTop: 12 }}><PayLinkForm onAdd={addPayLink} /></View>
            </View>
          ) : null}
        </Card>
      ))}
      <Field label="New profile name" value={label} onChangeText={setLabel} />
      <Button label="Create profile" onPress={() => void createProfile()} disabled={!label.trim()} />

      {pending ? <Body muted>An organization has not received your latest change yet. It is sent again automatically.</Body> : null}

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
            <Body muted style={{ fontSize: 14 }}>
              It is offered the next time you unlock with your passphrase — that passphrase is what protects your
              identity, and the biometrics only release it from this device’s secure storage.
            </Body>
          )}
        </Card>
      ) : null}
      <Button label="Show my recovery phrase" kind="secondary" icon={<LockIcon color={t.accent} size={18} />} onPress={() => router.push('/phrase')} />
      <Button label="Back up this phone" kind="secondary" icon={<DocumentIcon color={t.accent} size={18} />} onPress={() => router.push('/personal?back=1' as never)} />
      <Button label="Connect to an organization" kind="secondary" icon={<LinkIcon color={t.accent} size={18} />} onPress={() => router.push('/connect-org')} />
      <Button label="Scan a code" kind="secondary" icon={<ScanIcon color={t.accent} size={18} />} onPress={() => router.push('/add')} />
      <Button label="Diagnostics" kind="link" icon={<InfoIcon color={t.muted} size={16} />} onPress={() => router.push('/diagnostics')} />
      <Body muted style={{ fontSize: 14, marginTop: 8 }}>
        Your keys live in the embedded agent on this device, never on a server.
      </Body>
      <Body muted style={{ fontSize: 14 }}>CoActOS {VERSION}</Body>
    </TabScreen>
  );
}

const OTHER = 'Other';
/** Where people can pay you back. The link is checked, so that a known name leads to that service. */
function PayLinkForm({ onAdd }: { onAdd: (service: string, typed: string) => Promise<boolean> }) {
  const [open, setOpen] = useState(false);
  const [service, setService] = useState<string>(PAY_SERVICES[0].name);
  const [other, setOther] = useState('');
  const [typed, setTyped] = useState('');
  const name = service === OTHER ? other : service;
  const link = name.trim() ? payLink(name, typed) : null;
  if (!open) return <Button label="Add a payment link" kind="secondary" onPress={() => setOpen(true)} />;
  return (
    <>
      <Segmented label="Payment service" value={service} onChange={(s) => { setService(s); setTyped(''); }} options={[...PAY_SERVICES.map((s) => [s.name, s.name] as [string, string]), [OTHER, OTHER]]} />
      {service === OTHER ? <Field label="Name of the service" value={other} onChangeText={setOther} maxLength={60} /> : null}
      <Field label="Your payment link" value={typed} onChangeText={setTyped} autoCapitalize="none" autoCorrect={false}
        placeholder={PAY_SERVICES.find((s) => s.name === service)?.example ?? 'https://'} />
      <Body muted style={{ fontSize: 14 }}>
        {link ? `People will be sent to ${link.host}.` : typed.trim() ? `This is not a secure ${service === OTHER ? '' : `${service} `}link yet.` : 'Shared with every organization that gets this profile. Use it for gifts and paying each other back, not for sales.'}
      </Body>
      <Actions>
        <Button label="Save the payment link" disabled={!link} onPress={() => void onAdd(name, typed).then((ok) => { if (ok) { setOpen(false); setTyped(''); setOther(''); } })} />
        <Button label="Cancel" kind="ghost" onPress={() => setOpen(false)} />
      </Actions>
    </>
  );
}

/** The Profile page for a linked browser: who you are here, and the one profile this organization has. */
function WebProfile() {
  const [org, setOrg] = useState('this organization');
  const [me, setMe] = useState<MyOrgProfile | null>(null);
  const [error, setError] = useState<string | null>(null);
  const t = useTheme();
  useFocusEffect(useCallback(() => {
    void (async () => {
      try {
        const c = await browserClient();
        const token = await c.accessToken();
        const [mine, who] = await Promise.all([c.api.myProfile(token), c.api.me(token)]);
        setMe(mine); setOrg(who.org.name);
      } catch (e) { setError((e as Error).message); }
    })();
  }, []));
  return (
    <TabScreen active="profile" title="Profile">
      <ErrorText error={error} />
      {!me && !error ? <Body muted>Loading your profile…</Body> : null}
      {me ? (
        <>
          <Card>
            <Text style={{ color: t.fg, fontSize: 18, fontWeight: '600' }}>{me.displayName || 'Your identity'}</Text>
            <Text style={{ color: t.muted, fontSize: 14, marginTop: 4 }} selectable>{me.did}</Text>
          </Card>
          <SectionTitle>{`Your profile at ${org}`}</SectionTitle>
          <Card>{me.profile ? <SharedProfileView profile={me.profile} /> : <Body muted>Your phone has not sent a profile yet. Open {org} in the app to send it.</Body>}</Card>
          <Body muted>Every member can see this. Choose another profile or edit it in the app on your phone; your other profiles and private details are only there.</Body>
          <EarlierProfiles earlier={me.earlier} org={org} />
        </>
      ) : null}
      <Body muted style={{ fontSize: 14 }}>CoActOS {VERSION}</Body>
    </TabScreen>
  );
}
