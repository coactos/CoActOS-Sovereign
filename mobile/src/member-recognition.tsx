/** What others recognized a member for, on their card's page. */
import { View } from 'react-native';
import { WORK_LABELS, type Recognition } from '@coactos/client-core';
import { useOrg } from './org-context';
import { useLoad } from './use-load';
import { Actions, agoWithin, Badge, Body, Button, ConfirmButton, Card, CardTitle, ErrorText, Fold, Note } from './ui';

export function MemberRecognition({ did, name, you }: { did: string; name: string; you: boolean }) {
  const { me } = useOrg();
  // Absent on servers from before recognition.
  const has = me?.recognition !== undefined;
  const { data, error, act } = useLoad(async (s, tok) => (has ? s.api.memberRecognition(tok, did) : null), [did, has]);
  if (!data) return error ? <ErrorText error={error} /> : null;
  const shown = data.recognitions;
  return (
    <Card>
      <CardTitle>Recognition</CardTitle>
      <ErrorText error={error} />
      {data.badges.length ? data.badges.map((b) => (
        <View key={b.key} style={{ marginTop: 8, alignItems: 'flex-start' }}><Badge label={b.label} tone="warm" /><Note>{b.why}</Note></View>
      )) : shown.length ? null : <Note>{you ? 'When others recognize you for finished work, it shows here.' : `Nobody has recognized ${name} yet.`}</Note>}
      {shown.length ? (
        <Fold title="What for">
          {shown.map((r) => (
            <One key={r.id} r={r}>
              {r.open?.canAgree ? <Button label="I agree" kind="secondary" onPress={() => void act((s, tok) => s.api.agreeWithRecognition(tok, r.id))} /> : null}
              {data.yours ? <Button label={r.hidden ? 'Show' : 'Hide'} kind="link" onPress={() => void act((s, tok) => s.api.hideRecognition(tok, r.id, !r.hidden))} /> : null}
              {me?.isOrgAdmin && !data.yours ? <ConfirmButton label="Remove" question={`Remove this recognition of ${name}? It no longer counts toward their badges.`} yes="Remove" onConfirm={() => void act((s, tok) => s.api.removeRecognition(tok, r.id))} /> : null}
            </One>
          ))}
        </Fold>
      ) : null}
    </Card>
  );
}

const list = (names: string[]) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);

function One({ r, children }: { r: Recognition; children: React.ReactNode }) {
  return (
    <View style={{ marginTop: 14, opacity: r.hidden ? 0.6 : 1 }}>
      <Body style={{ fontWeight: '600', marginBottom: 2 }}>{r.open?.name ?? `${WORK_LABELS[r.kind]} in a group you are not in`}</Body>
      {r.open?.note ? <Body style={{ marginBottom: 2 }}>{`“${r.open.note}”`}</Body> : null}
      <Note>{`${r.open ? list(r.open.by) : `${r.people} people`}, ${agoWithin(r.at)}${r.open?.skill ? `. Skill: ${r.open.skill}` : ''}${r.hidden ? '. Hidden: only you see this' : ''}`}</Note>
      <Actions>{children}</Actions>
    </View>
  );
}
