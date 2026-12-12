/**
 * Organization admins: what the public landing page at this instance's domain shows —
 * the org name and description (each hide-able), join instructions with an optional
 * "Apply" / "Join" button, and the "Log in" link that leads to the QR sign-in page.
 */
import { useEffect, useState } from 'react';
import { Text } from 'react-native';
import { useRouter } from 'expo-router';
import type { OrgLandingButton } from '@coactos/client-core';
import { useLoad } from '../../../use-load';
import { Body, Button, Card, Checkbox, ErrorText, Field, Screen, SectionTitle, Segmented } from '../../../ui';

const BUTTONS: Array<[OrgLandingButton, string]> = [
  ['none', 'No button'],
  ['join', '“Join” button'],
  ['apply', '“Apply” button'],
];

export default function OrgLanding() {
  const router = useRouter();
  const { data, error, act } = useLoad((s, tok) => s.api.orgLanding(tok), []);

  const [description, setDescription] = useState('');
  const [hideName, setHideName] = useState(false);
  const [hideDescription, setHideDescription] = useState(false);
  const [joinText, setJoinText] = useState('');
  const [joinButton, setJoinButton] = useState<OrgLandingButton>('none');
  const [joinUrl, setJoinUrl] = useState('');
  const [seeded, setSeeded] = useState(false);

  useEffect(() => {
    if (!data || seeded) return;
    setDescription(data.description);
    setHideName(data.hideName);
    setHideDescription(data.hideDescription);
    setJoinText(data.joinText);
    setJoinButton(data.joinButton);
    setJoinUrl(data.joinUrl);
    setSeeded(true);
  }, [data, seeded]);

  const save = () => void act((s, tok) => s.api.setOrgLanding(tok, {
    description, hideName, hideDescription, joinText, joinButton,
    joinUrl: joinButton === 'none' ? '' : joinUrl,
  }));

  return (
    <Screen title="Landing page" onBack={() => router.back()}>
      <Body muted>
        What people see at <Text style={{ fontWeight: '600' }}>{data?.domain ?? ''}</Text> before they open the app.
        Everything is optional — hide what you don’t want to show.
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
        {joinButton !== 'none' ? (
          <>
            <Field
              label="Button goes to (a URL or an app path)"
              value={joinUrl}
              onChangeText={setJoinUrl}
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="url"
              maxLength={500}
              placeholder="https://… or /directory"
            />
            <Body muted style={{ fontSize: 12 }}>
              “Apply” suits an external application form; “Join” suits your own in-app flow. Leave the instructions as the
              main guidance and use the button only when there is a single place to send people.
            </Body>
          </>
        ) : null}
      </Card>
      <Button label="Save" onPress={save} disabled={!seeded} />
    </Screen>
  );
}