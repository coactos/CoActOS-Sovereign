/** How you appear in this organization: your card, your icon, your name and the profile it gets. */
import { useEffect, useState } from 'react';
import { Pressable, View } from 'react-native';
import { useRouter } from 'expo-router';
import { ICON_COLORS, type MemberSummary } from '@coactos/client-core';
import { Avatar } from '../../../avatar';
import { MemberCard } from '../../../member-card';
import { useOrg } from '../../../org-context';
import { refreshPeople } from '../../../people';
import { pickPicture } from '../../../pick-picture';
import { EarlierProfiles, ProfileChoice, SharedProfileView } from '../../../profile-choice';
import { IS_WEB, orgParam } from '../../../session';
import { useLoad } from '../../../use-load';
import { Actions, Body, Button, Card, ErrorText, Field, Note, Screen, SectionTitle, useTheme } from '../../../ui';

export default function MyProfileHere() {
  const router = useRouter();
  const { session, me, error } = useOrg();
  const card = useLoad((s, tok) => (me ? s.api.member(tok, me.did) : Promise.resolve(null)), [me?.did, me?.displayName]);
  const base = session ? `/org/${orgParam(session.instance)}` : '';
  return (
    <Screen title="My card and profile" onBack={() => router.back()}>
      <ErrorText error={error ?? card.error} />
      {card.data && me ? (
        <>
          <MemberCard member={card.data} orgName={me.org.name} />
          <Button label="Show my card" onPress={() => router.push(`${base}/my-card` as never)} />
          <SectionTitle>Icon</SectionTitle>
          <IconEditor member={card.data} onChanged={card.reload} />
          <SectionTitle>Name</SectionTitle>
          <NameEditor />
          <SectionTitle>Profile</SectionTitle>
          {!session ? null : IS_WEB
            ? <AsStored org={me.org.name} />
            : (
              <>
                <Body muted>Choose which of your profiles {me.org.name} gets. It’s shown on your card.</Body>
                <ProfileChoice org={session.instance} orgName={me.org.name} />
              </>
            )}
        </>
      ) : null}
    </Screen>
  );
}

function IconEditor({ member, onChanged }: { member: MemberSummary; onChanged: () => Promise<void> }) {
  const t = useTheme();
  const { act, error } = useLoad(() => Promise.resolve(null), []);
  const [failed, setFailed] = useState<string | null>(null);
  const [linking, setLinking] = useState(false);
  const [link, setLink] = useState('');
  const [busy, setBusy] = useState(false);
  const change = async (body: { color?: string; data?: string; url?: string; removePicture?: boolean }) => {
    setBusy(true); setFailed(null);
    const ok = await act(async (s, tok) => { await s.api.setIcon(tok, body); await refreshPeople(s); });
    if (ok) { setLinking(false); setLink(''); await onChanged(); }
    setBusy(false);
  };
  const upload = async () => {
    setFailed(null);
    try { const data = await pickPicture(); if (data) await change({ data }); } catch (e) { setFailed((e as Error).message); }
  };
  const picture = member.icon?.picture ?? null;
  return (
    <Card>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 16 }}>
        <Avatar did={member.did} name={member.displayName} icon={member.icon} size={64} still />
        <View style={{ flex: 1 }}><Body muted style={{ marginBottom: 0 }}>{picture ? 'Your picture is shown wherever you appear here.' : 'Your initials are shown until you add a picture. Pick any color you like.'}</Body></View>
      </View>
      <ErrorText error={failed ?? error} />
      {!picture ? (
        <View accessibilityRole="radiogroup" accessibilityLabel="Color" style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 14 }}>
          {ICON_COLORS.map((c, i) => {
            const on = member.icon?.color === c;
            return (
              <Pressable key={c} disabled={busy} accessibilityRole="radio" aria-checked={on} accessibilityLabel={`Color ${i + 1}`} onPress={() => void change({ color: c })}
                style={{ width: 44, height: 44, borderRadius: 22, borderWidth: 3, borderColor: on ? t.fg : 'transparent', alignItems: 'center', justifyContent: 'center' }}>
                <View style={{ width: 32, height: 32, borderRadius: 16, backgroundColor: c }} />
              </Pressable>
            );
          })}
        </View>
      ) : null}
      {linking ? (
        <View style={{ marginTop: 14 }}>
          <Field label="Link to a picture" placeholder="https://" value={link} onChangeText={setLink} autoCapitalize="none" autoCorrect={false} keyboardType="url"
            hint="Everyone’s app loads it from that website, so the website can tell when it is viewed. Uploading avoids that." />
          <Actions>
            <Button label="Use this link" busy={busy} disabled={!link.trim()} onPress={() => void change({ url: link.trim() })} />
            <Button label="Cancel" kind="link" onPress={() => setLinking(false)} />
          </Actions>
        </View>
      ) : (
        <Actions>
          <Button label={picture ? 'Change picture' : 'Upload a picture'} kind="secondary" busy={busy} onPress={() => void upload()} />
          <Button label="Link to a picture" kind="link" onPress={() => setLinking(true)} />
          {picture ? <Button label="Use my initials" kind="link" onPress={() => void change({ removePicture: true })} /> : null}
        </Actions>
      )}
    </Card>
  );
}

function NameEditor() {
  const { session, me, reload } = useOrg();
  const [name, setName] = useState(me?.displayName ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => setName(me?.displayName ?? ''), [me?.displayName]);
  const save = async () => {
    if (!session) return;
    setBusy(true); setError(null);
    try { await session.api.updateProfile(await session.token(), { displayName: name.trim() }); await reload(); await refreshPeople(session); }
    catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <Card>
      <Field label={`Your name in ${me?.org.name ?? 'this organization'}`} value={name} onChangeText={setName} maxLength={80} />
      <ErrorText error={error} />
      <Button label="Save name" kind="secondary" busy={busy} disabled={!name.trim() || name.trim() === me?.displayName} onPress={() => void save()} />
    </Card>
  );
}

export function AsStored({ org }: { org: string }) {
  const { data, error } = useLoad((s, tok) => s.api.myProfile(tok), []);
  return (
    <>
      <ErrorText error={error} />
      {data ? <Card>{data.profile ? <SharedProfileView profile={data.profile} /> : <Body muted>Your phone has not sent a profile yet. Open {org} in the app to send it.</Body>}<Note>To choose another profile or edit this one, use the app on your phone. Your other profiles and private details are only there.</Note></Card> : null}
      {data ? <EarlierProfiles earlier={data.earlier} org={org} /> : null}
    </>
  );
}
