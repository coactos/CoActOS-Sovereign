/** Your organization card and everything that can be changed on it: picture, colour, name and the profile it shows. */
import { useEffect, useState } from 'react';
import { Pressable, View } from 'react-native';
import { useRouter } from 'expo-router';
import { ICON_COLORS, iconColor, type MemberSummary } from '@coactos/client-core';
import { Avatar } from './avatar';
import { MemberCard } from './member-card';
import { useOrg } from './org-context';
import { refreshPeople } from './people';
import { pickPicture } from './pick-picture';
import { EarlierProfiles, ProfileChoice, SharedProfileView } from './profile-choice';
import { IS_WEB, orgParam } from './session';
import { useLoad } from './use-load';
import { Actions, Body, Button, Card, CardTitle, ErrorText, Field, Note, useTheme } from './ui';

/** `folded` shows the card alone until the person chooses to edit it (the Profile tab, which has the profiles themselves below). */
export function MyOrgCard({ folded, sent }: { folded?: boolean; /** Goes up when a profile was sent, so the card is read again. */ sent?: number }) {
  const router = useRouter();
  const { session, me, error } = useOrg();
  const card = useLoad((s, tok) => (me ? s.api.member(tok, me.did) : Promise.resolve(null)), [me?.did, me?.displayName, sent]);
  const [open, setOpen] = useState(!folded);
  if (!card.data || !me || !session) return <ErrorText error={error ?? card.error} />;
  return (
    <>
      <ErrorText error={error ?? card.error} />
      <MemberCard member={card.data} orgName={me.org.name} />
      <Actions even>
        <Button label="Show my card" onPress={() => router.push(`/org/${orgParam(session.instance)}/my-card` as never)} />
        {folded ? <Button label={open ? 'Done editing' : 'Edit my card'} kind="secondary" onPress={() => setOpen(!open)} /> : null}
      </Actions>
      {open ? (
        <>
          <LooksEditor member={card.data} onChanged={card.reload} />
          {IS_WEB ? <AsStored org={me.org.name} /> : <ProfileChoice org={session.instance} orgName={me.org.name} here={folded} onSent={() => void card.reload()} />}
        </>
      ) : null}
    </>
  );
}

function LooksEditor({ member, onChanged }: { member: MemberSummary; onChanged: () => Promise<void> }) {
  const t = useTheme();
  const { session, me, reload } = useOrg();
  const [failed, setFailed] = useState<string | null>(null);
  const [linking, setLinking] = useState(false);
  const [link, setLink] = useState('');
  const [name, setName] = useState(member.displayName);
  const [busy, setBusy] = useState<'picture' | 'name' | null>(null);
  useEffect(() => setName(member.displayName), [member.displayName]);
  if (!session) return null;

  const run = async (what: 'picture' | 'name', fn: () => Promise<unknown>) => {
    setBusy(what); setFailed(null);
    try { await fn(); await refreshPeople(session); await onChanged(); } catch (e) { setFailed((e as Error).message); } finally { setBusy(null); }
  };
  const change = (body: { color?: string; data?: string; url?: string; removePicture?: boolean }) => run('picture', async () => {
    await session.api.setIcon(await session.token(), body); setLinking(false); setLink('');
  });
  const upload = async () => {
    setFailed(null);
    try { const data = await pickPicture(); if (data) await change({ data }); } catch (e) { setFailed((e as Error).message); }
  };
  const picture = member.icon?.picture ?? null;
  const renamed = name.trim() !== member.displayName;
  return (
    <Card>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 16 }}>
        <Avatar did={member.did} name={member.displayName} icon={member.icon} size={64} still />
        <View style={{ flex: 1 }}>
          <CardTitle>{picture ? 'Picture' : 'Picture or color'}</CardTitle>
          <Note>{picture ? 'Shown wherever you appear here.' : 'Your initials are shown until you add a picture.'}</Note>
        </View>
      </View>
      <ErrorText error={failed} />
      {!picture ? (
        <View accessibilityRole="radiogroup" accessibilityLabel="Color" style={{ flexDirection: 'row', flexWrap: 'wrap', marginTop: 14, maxWidth: 300 }}>
          {ICON_COLORS.map((c, i) => {
            const on = iconColor(member.icon, member.did) === c;
            return (
              <Pressable key={c} disabled={busy !== null} accessibilityRole="radio" aria-checked={on} accessibilityLabel={`Color ${i + 1}`} onPress={() => void change({ color: c })}
                style={{ width: '20%', height: 50, alignItems: 'center', justifyContent: 'center' }}>
                <View style={{ width: 44, height: 44, borderRadius: 22, borderWidth: 3, borderColor: on ? t.fg : 'transparent', alignItems: 'center', justifyContent: 'center' }}>
                  <View style={{ width: 32, height: 32, borderRadius: 16, backgroundColor: c }} />
                </View>
              </Pressable>
            );
          })}
        </View>
      ) : null}
      {linking ? (
        <View style={{ marginTop: 14 }}>
          <Field label="Link to a picture" placeholder="https://" value={link} onChangeText={setLink} autoCapitalize="none" autoCorrect={false} keyboardType="url"
            hint="Everyone’s app loads it from that website, so the website can tell when it is viewed. Uploading avoids that." />
          <Actions even>
            <Button label="Use this link" busy={busy === 'picture'} disabled={!link.trim()} onPress={() => void change({ url: link.trim() })} />
            <Button label="Cancel" kind="secondary" onPress={() => setLinking(false)} />
          </Actions>
        </View>
      ) : (
        <Actions even>
          <Button label={picture ? 'Change picture' : 'Upload a picture'} kind="secondary" busy={busy === 'picture'} onPress={() => void upload()} />
          {picture
            ? <Button label="Use my initials" kind="secondary" disabled={busy !== null} onPress={() => void change({ removePicture: true })} />
            : <Button label="Use a link" kind="secondary" onPress={() => setLinking(true)} />}
        </Actions>
      )}
      <View style={{ height: 1, backgroundColor: t.border, marginTop: 8, marginBottom: 16 }} />
      <Field label={`Your name in ${me?.org.name ?? 'this organization'}`} value={name} onChangeText={setName} maxLength={80} />
      {renamed ? (
        <Actions even>
          <Button label="Save name" busy={busy === 'name'} disabled={!name.trim()} onPress={() => void run('name', async () => { await session.api.updateProfile(await session.token(), { displayName: name.trim() }); await reload(); })} />
          <Button label="Cancel" kind="secondary" onPress={() => setName(member.displayName)} />
        </Actions>
      ) : null}
    </Card>
  );
}

function AsStored({ org }: { org: string }) {
  const { data, error } = useLoad((s, tok) => s.api.myProfile(tok), []);
  return (
    <>
      <ErrorText error={error} />
      {data ? <Card>{data.profile ? <SharedProfileView profile={data.profile} /> : <Body muted>Your phone has not sent a profile yet. Open {org} in the app to send it.</Body>}<Note>To choose another profile or edit this one, use the app on your phone. Your other profiles and private details are only there.</Note></Card> : null}
      {data ? <EarlierProfiles earlier={data.earlier} org={org} /> : null}
    </>
  );
}
