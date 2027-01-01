/** Your profiles, kept on this phone: what each says, which details it shares, and which organizations get it. */
import { useCallback, useEffect, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { isPayDetail, isShared, PAY_SERVICES, payDetailKey, payLink, profileFor } from '@coactos/client-core';
import { ChevronRightIcon } from './icons';
import { sameOrg } from './org-skills';
import { profileChoice } from './personal-space';
import { profile, type ProfileClaim, type ProfileRow } from './profile';
import { profileWaiting, syncProfiles } from './profile-sync';
import { knownOrgs } from './session';
import { Actions, Badge, Body, Button, Card, CardTitle, Checkbox, ErrorText, Field, Note, Segmented, useTheme } from './ui';

/** What is open under a profile: only one thing at a time. */
type Doing = { kind: 'about'; label: string; purpose: string } | { kind: 'detail' } | { kind: 'pay' } | { kind: 'remove' } | { kind: 'claim'; uuid: string; value: string; removing?: boolean } | null;

/** `start` is the profile to show opened, or `new` to begin with making one. */
export function ProfilesSection({ onSent, start }: { onSent: () => void; start?: string }) {
  const t = useTheme();
  const [profiles, setProfiles] = useState<ProfileRow[] | null>(null);
  const [usedBy, setUsedBy] = useState<Record<string, string[]>>({});
  const [pending, setPending] = useState(false);
  const [openUuid, setOpenUuid] = useState<string | null>(null);
  const [claims, setClaims] = useState<ProfileClaim[]>([]);
  const [doing, setDoing] = useState<Doing>(null);
  const [claimKey, setClaimKey] = useState('');
  const [claimValue, setClaimValue] = useState('');
  const [label, setLabel] = useState<string | null>(start === 'new' ? '' : null);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    try {
      // Which organizations get which profile, so that a change says who will see it.
      const [list, orgs, choices] = await Promise.all([profile.listProfiles(), knownOrgs(), profileChoice.list()]);
      const by: Record<string, string[]> = {};
      for (const o of orgs) {
        const pick = profileFor(list, choices.find((c) => sameOrg(c.org, o.url))?.profileUuid ?? null);
        if (pick) (by[pick.profile.uuid] ??= []).push(o.orgName);
      }
      setProfiles(list); setUsedBy(by); setPending(profileWaiting());
    } catch (e) { setError((e as Error).message); }
  }, []);
  useFocusEffect(useCallback(() => { void reload(); }, [reload]));
  useEffect(() => {
    if (!start || start === 'new') return;
    profile.claims(start).then((c) => { setClaims(c); setOpenUuid(start); }, (e: Error) => setError(e.message));
  }, [start]);

  const toggle = async (p: ProfileRow) => {
    setError(null); setDoing(null); setClaimKey(''); setClaimValue('');
    if (openUuid === p.uuid) { setOpenUuid(null); return; }
    try { setClaims(await profile.claims(p.uuid)); setOpenUuid(p.uuid); } catch (e) { setError((e as Error).message); }
  };
  /** Run a change, show the result, and send it to the organizations that get this profile. */
  const change = async (fn: () => Promise<unknown>): Promise<boolean> => {
    setError(null);
    try {
      await fn();
      await reload();
      if (openUuid && (await profile.listProfiles()).some((p) => p.uuid === openUuid)) setClaims(await profile.claims(openUuid));
      setDoing(null);
      void syncProfiles().then(() => { setPending(profileWaiting()); onSent(); });
      return true;
    } catch (e) { setError((e as Error).message); return false; }
  };
  const addPayLink = async (service: string, typed: string) => {
    const link = payLink(service, typed);
    if (!openUuid || !link) return;
    await change(async () => {
      const key = payDetailKey(link.service);
      const had = claims.find((c) => c.claimKey === key);
      if (had) await profile.updateClaim(had.uuid, { claimValue: link.url, disclosure: 'always' });
      else await profile.addClaim({ profileUuid: openUuid, claimKey: key, claimValue: link.url, disclosure: 'always' });
    });
  };
  const cancel = <Button label="Cancel" kind="secondary" onPress={() => setDoing(null)} />;

  const detail = (c: ProfileClaim) => (
    <View key={c.uuid} style={{ borderTopWidth: 1, borderTopColor: t.border }}>
      <Pressable accessibilityRole="button" aria-expanded={doing?.kind === 'claim' && doing.uuid === c.uuid}
        onPress={() => setDoing(doing?.kind === 'claim' && doing.uuid === c.uuid ? null : { kind: 'claim', uuid: c.uuid, value: c.claimValue ?? '' })}
        style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 56, paddingVertical: 8, opacity: pressed ? 0.6 : 1 })}>
        <View style={{ flex: 1 }}>
          <Text style={{ color: t.muted, fontSize: 14, lineHeight: 19 }}>{c.claimKey}</Text>
          <Text style={{ color: t.fg, fontSize: 16, lineHeight: 22 }}>{c.claimValue ?? '—'}</Text>
        </View>
        <Badge label={isShared(c) ? 'Shared' : 'Private'} tone={isShared(c) ? 'ok' : 'muted'} />
      </Pressable>
      {doing?.kind === 'claim' && doing.uuid === c.uuid ? (
        <View style={{ paddingBottom: 8 }}>
          <Field label={c.claimKey} value={doing.value} onChangeText={(value) => setDoing({ ...doing, value })} />
          <Checkbox label="Share it with organizations that get this profile" checked={isShared(c)}
            onChange={(on) => void change(() => profile.updateClaim(c.uuid, { disclosure: on ? 'always' : 'discretionary' }))} />
          {doing.removing ? (
            <>
              <Body>{`Remove “${c.claimKey}” from this profile?${isShared(c) ? ' Organizations that get this profile will no longer see it.' : ''} This can’t be undone.`}</Body>
              <Actions even>
                <Button label="Remove it" kind="danger" onPress={() => void change(() => profile.removeClaim(c.uuid))} />
                <Button label="Keep it" kind="secondary" onPress={() => setDoing({ ...doing, removing: false })} />
              </Actions>
            </>
          ) : (
            <Actions even>
              <Button label="Save" onPress={() => void change(() => profile.updateClaim(c.uuid, { claimValue: doing.value.trim() || null }))} />
              <Button label="Remove" kind="secondary" onPress={() => setDoing({ ...doing, removing: true })} />
            </Actions>
          )}
        </View>
      ) : null}
    </View>
  );

  const opened = (p: ProfileRow) => {
    const shownTo = usedBy[p.uuid] ?? [];
    return (
      <View style={{ paddingHorizontal: 18, paddingBottom: 10 }}>
        {p.purpose && doing?.kind !== 'about' ? <Body>{p.purpose}</Body> : null}
        {claims.length ? claims.map(detail) : <Body muted>No details yet.</Body>}
        {claims.length ? <View style={{ height: 1, backgroundColor: t.border, marginBottom: 8 }} /> : null}
        {doing?.kind === 'about' ? (
          <>
            <Field label="Profile name" value={doing.label} onChangeText={(v) => setDoing({ ...doing, label: v })} maxLength={200} />
            <Field label="About (optional)" value={doing.purpose} onChangeText={(v) => setDoing({ ...doing, purpose: v })} maxLength={1000}
              hint="The name and this text are shown to organizations that get this profile." />
            <Actions even>
              <Button label="Save" disabled={!doing.label.trim()} onPress={() => void change(() => profile.updateProfile(p.uuid, { label: doing.label.trim(), purpose: doing.purpose.trim() || null }))} />
              {cancel}
            </Actions>
          </>
        ) : doing?.kind === 'detail' ? (
          <>
            <Field label="New detail (for example, role)" value={claimKey} onChangeText={setClaimKey} />
            <Field label="What it says" value={claimValue} onChangeText={setClaimValue} hint="It is private until you share it." />
            <Actions even>
              <Button label="Add detail" disabled={!claimKey.trim() || isPayDetail({ key: claimKey.trim() })} onPress={() => void change(async () => {
                await profile.addClaim({ profileUuid: p.uuid, claimKey: claimKey.trim(), claimValue: claimValue.trim() || null, disclosure: 'discretionary' });
                setClaimKey(''); setClaimValue('');
              })} />
              {cancel}
            </Actions>
          </>
        ) : doing?.kind === 'pay' ? <PayLinkForm onAdd={addPayLink} cancel={cancel} />
          : doing?.kind === 'remove' ? (
            <>
              <Body>{shownTo.length ? `${shownTo.join(', ')} will get your default profile instead. ` : ''}This cannot be undone.</Body>
              <Actions even>
                <Button label="Remove this profile" kind="danger" onPress={() => void change(async () => { await profile.removeProfile(p.uuid); setOpenUuid(null); })} />
                <Button label="Keep it" kind="secondary" onPress={() => setDoing(null)} />
              </Actions>
            </>
          ) : (
            <Actions even>
              <Button label="Add a detail" kind="link" onPress={() => setDoing({ kind: 'detail' })} />
              <Button label="Add a payment link" kind="link" onPress={() => setDoing({ kind: 'pay' })} />
              <Button label="Edit name and text" kind="link" onPress={() => setDoing({ kind: 'about', label: p.label, purpose: p.purpose ?? '' })} />
              {p.isDefault ? null : <Button label="Make default" kind="link" onPress={() => void change(() => profile.updateProfile(p.uuid, { setDefault: true }))} />}
              <Button label="Remove profile" kind="link" onPress={() => setDoing({ kind: 'remove' })} />
            </Actions>
          )}
      </View>
    );
  };

  return (
    <>
      <Body muted>Each organization gets one of these: your default, unless you choose another for it. Details are private unless you share them.</Body>
      <ErrorText error={error} />
      {profiles?.length === 0 ? <Body muted>No profiles yet.</Body> : null}
      {profiles?.map((p) => {
        const on = openUuid === p.uuid;
        return (
          <Card key={p.uuid} flush>
            <Pressable accessibilityRole="button" aria-expanded={on} onPress={() => void toggle(p)}
              style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 68, paddingHorizontal: 18, paddingVertical: 12, backgroundColor: pressed ? t.tint : 'transparent' })}>
              <View style={{ flex: 1 }}>
                <CardTitle>{p.label}</CardTitle>
                <Note>{usedBy[p.uuid]?.length ? `Shown to ${usedBy[p.uuid].join(', ')}` : 'Not shown to any organization'}</Note>
              </View>
              {p.isDefault ? <Badge label="Default" tone="accent" /> : null}
              <View style={{ transform: [{ rotate: on ? '-90deg' : '90deg' }] }}><ChevronRightIcon color={t.muted} size={20} /></View>
            </Pressable>
            {on ? opened(p) : null}
          </Card>
        );
      })}
      {label === null ? (profiles ? <Button label="New profile" kind="secondary" full onPress={() => setLabel('')} /> : null) : (
        <Card>
          <Field label="Name of the new profile" value={label} onChangeText={setLabel} maxLength={200} />
          <Actions even>
            <Button label="Create profile" disabled={!label.trim()} onPress={() => void change(() => profile.createProfile({ label: label.trim() })).then((ok) => { if (ok) setLabel(null); })} />
            <Button label="Cancel" kind="secondary" onPress={() => setLabel(null)} />
          </Actions>
        </Card>
      )}
      {pending ? <Body muted>An organization has not received your latest change yet. It is sent again automatically.</Body> : null}
    </>
  );
}

const OTHER = 'Other';
/** Where people can pay you back. The link is checked, so that a known name leads to that service. */
function PayLinkForm({ onAdd, cancel }: { onAdd: (service: string, typed: string) => Promise<void>; cancel: React.ReactNode }) {
  const [service, setService] = useState<string>(PAY_SERVICES[0].name);
  const [other, setOther] = useState('');
  const [typed, setTyped] = useState('');
  const name = service === OTHER ? other : service;
  const link = name.trim() ? payLink(name, typed) : null;
  return (
    <>
      <Segmented label="Payment service" value={service} onChange={(s) => { setService(s); setTyped(''); }} options={[...PAY_SERVICES.map((s) => [s.name, s.name] as [string, string]), [OTHER, OTHER]]} />
      {service === OTHER ? <Field label="Name of the service" value={other} onChangeText={setOther} maxLength={60} /> : null}
      <Field label="Your payment link" value={typed} onChangeText={setTyped} autoCapitalize="none" autoCorrect={false}
        placeholder={PAY_SERVICES.find((s) => s.name === service)?.example ?? 'https://'} />
      <Body muted style={{ fontSize: 14 }}>
        {link ? `People will be sent to ${link.host}.` : typed.trim() ? `This is not a secure ${service === OTHER ? '' : `${service} `}link yet.` : 'Shared with every organization that gets this profile. Use it for gifts and paying each other back, not for sales.'}
      </Body>
      <Actions even><Button label="Save" disabled={!link} onPress={() => void onAdd(name, typed)} />{cancel}</Actions>
    </>
  );
}
