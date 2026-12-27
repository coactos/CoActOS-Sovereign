/**
 * Organization admins: what the public landing page at this instance's domain shows —
 * the org name and description (each hide-able), join instructions with an optional
 * "Apply" / "Join" button, and the "Log in" link that leads to the QR sign-in page.
 */
import { useEffect, useState } from 'react';
import { Image, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import type { OrgLandingButton } from '@coactos/client-core';
import { useLoad } from '../../../use-load';
import { pickLogo } from '../../../pick-picture';
import { Actions, Body, Button, Card, Checkbox, ErrorText, Field, Screen, SectionTitle, Segmented } from '../../../ui';

const BUTTONS: Array<[OrgLandingButton, string]> = [
  ['none', 'No button'],
  ['join', '“Join” button'],
  ['apply', '“Apply” button'],
];

export default function OrgLanding() {
  const router = useRouter();
  const { data, error, act, session } = useLoad((s, tok) => s.api.orgLanding(tok), []);
  const dir = useLoad((s, tok) => s.api.orgDirectoryListing(tok), []);

  const [description, setDescription] = useState('');
  const [hideName, setHideName] = useState(false);
  const [hideDescription, setHideDescription] = useState(false);
  const [joinText, setJoinText] = useState('');
  const [joinButton, setJoinButton] = useState<OrgLandingButton>('none');
  const [showMembers, setShowMembers] = useState(true);
  const [logoLink, setLogoLink] = useState('');
  const [seeded, setSeeded] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);

  useEffect(() => {
    if (!data || seeded) return;
    setDescription(data.description);
    setHideName(data.hideName);
    setHideDescription(data.hideDescription);
    setJoinText(data.joinText);
    setJoinButton(data.joinButton);
    setShowMembers(data.showMembers);
    setSeeded(true);
  }, [data, seeded]);

  const save = () => void act((s, tok) => s.api.setOrgLanding(tok, {
    description, hideName, hideDescription, joinText, joinButton, showMembers,
  }));

  const logoUri = data?.logoUrl
    ? (data.logoUrl.startsWith('http') ? data.logoUrl : `${session?.instance ?? ''}${data.logoUrl}`)
    : null;

  const uploadLogo = async () => {
    setFailed(null);
    try { const picture = await pickLogo(); if (picture) await act((s, tok) => s.api.setOrgLogo(tok, { data: picture, mime: 'image/png' })); }
    catch (e) { setFailed((e as Error).message); }
  };

  return (
    <Screen title="Landing page" onBack={() => router.back()}>
      <Body muted>
        What people see at <Text style={{ fontWeight: '600' }}>{data?.domain ?? ''}</Text> before they open the app.
        Everything is optional: hide what you don’t want to show.
      </Body>
      <ErrorText error={error} />
      <SectionTitle>Organization</SectionTitle>
      <Card>
        <Checkbox
          label={`Show the organization name${data ? ` (“${data.orgName}”)` : ''}`}
          checked={!hideName}
          onChange={(v) => setHideName(!v)}
        />
        <Field
          label="Description"
          value={description}
          onChangeText={setDescription}
          multiline
          numberOfLines={4}
          maxLength={2000}
          placeholder="What is this organization about?"
        />
        <Checkbox
          label="Show the description"
          checked={!hideDescription}
          onChange={(v) => setHideDescription(!v)}
        />
        <Checkbox
          label="Show “Number of members”"
          checked={showMembers}
          onChange={setShowMembers}
        />
      </Card>
      <SectionTitle>Logo or picture</SectionTitle>
      <Card>
        {logoUri ? (
          <View style={{ alignSelf: 'flex-start', backgroundColor: '#ffffff', borderRadius: 14, padding: 8, marginBottom: 4 }}><Image source={{ uri: logoUri }} style={{ width: 128, height: 128, resizeMode: 'contain' }} /></View>
        ) : <Body muted>None yet. The page shows a landscape until you add one.</Body>}
        <ErrorText error={failed} />
        <Actions even>
          <Button label={logoUri ? 'Change it' : 'Upload a picture'} kind="secondary" onPress={() => void uploadLogo()} />
          {data?.logoUrl ? <Button label="Remove it" kind="secondary" onPress={() => void act((s, tok) => s.api.removeOrgLogo(tok))} /> : null}
        </Actions>
        <Field label="Or use a link to a picture" value={logoLink} onChangeText={setLogoLink} autoCapitalize="none" autoCorrect={false} keyboardType="url" placeholder="https://…" />
        {logoLink.trim() ? <Button label="Use this link" onPress={() => void act((s, tok) => s.api.setOrgLogoUrl(tok, { url: logoLink.trim() })).then((ok) => { if (ok) setLogoLink(''); })} /> : null}
      </Card>
      <SectionTitle>Joining</SectionTitle>
      <Card>
        <Field
          label="Instructions on how to join"
          value={joinText}
          onChangeText={setJoinText}
          multiline
          numberOfLines={4}
          maxLength={3000}
          placeholder="e.g. “Email membership@… to ask to join.”"
        />
        <Segmented label="Button" value={joinButton} onChange={setJoinButton} options={BUTTONS} />
        <Body muted style={{ fontSize: 14, marginTop: 4 }}>
          {joinButton === 'join'
            ? 'A “Join” button opens a built-in /join page: anyone scans its code with CoActOS to become a member.'
            : joinButton === 'apply'
              ? 'An “Apply” button opens a built-in /apply page: applicants scan its code and their request goes to the admins, who accept, decline, or ask to meet.'
              : 'No button is shown; use the instructions above to tell people how to join.'}
        </Body>
      </Card>
      <SectionTitle>Public directory</SectionTitle>
      <Card>
        {!dir.data?.directoryUrl ? (
          <Body muted style={{ fontSize: 14 }}>No public directory is configured for this instance.</Body>
        ) : dir.data.listed ? (
          <Body>This organization is listed in the public directory.</Body>
        ) : (
          <Body muted>List this organization so people can find it in the public directory.</Body>
        )}
        {dir.error ? <ErrorText error={dir.error} /> : null}
        {dir.data?.directoryUrl ? (
          <Button
            label={dir.data.listed ? 'Withdraw from the directory' : 'List this org publicly'}
            kind="secondary"
            onPress={() => void dir.act((s, tok) => (dir.data?.listed ? s.api.unlistOrgDirectoryListing(tok) : s.api.setOrgDirectoryListing(tok)))}
          />
        ) : null}
      </Card>
      <Button label="Save" onPress={save} disabled={!seeded} />
    </Screen>
  );
}