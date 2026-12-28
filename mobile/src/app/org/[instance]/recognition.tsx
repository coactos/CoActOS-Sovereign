/** Recognizing people for finished work: agree with what others said, or say it yourself. */
import { useState } from 'react';
import { View } from 'react-native';
import { useRouter } from 'expo-router';
import { WORK_LABELS, type FinishedWork, type WaitingRecognition } from '@coactos/client-core';
import { useLoad } from '../../../use-load';
import { AwardIcon } from '../../../icons';
import { Actions, agoWithin, Badge, Body, Button, Card, CardTitle, EmptyState, ErrorText, Field, Note, PersonPicker, Row, Screen, SectionTitle, Segmented, useTheme } from '../../../ui';

const place = (w: { kind: FinishedWork['kind']; name: string; circleName: string | null }) =>
  `${WORK_LABELS[w.kind]}${w.circleName && w.circleName !== w.name ? ` in ${w.circleName}` : ''}`;

export default function RecognitionPage() {
  const t = useTheme();
  const router = useRouter();
  const { data, error, act } = useLoad((s, tok) => s.api.recognition(tok), []);
  const [open, setOpen] = useState<string | null>(null);
  const key = (w: FinishedWork) => `${w.kind} ${w.id}`;
  return (
    <Screen title="Recognition" onBack={() => router.back()}>
      <ErrorText error={error} />
      <Body muted>When work is finished, say what someone did for it. It shows on their card once someone else who was part of it agrees.</Body>
      {data?.waiting.length ? (
        <>
          <SectionTitle>Do you agree?</SectionTitle>
          {data.waiting.map((w) => (
            <Said key={w.id} w={w}>
              <Button label="I agree" onPress={() => void act((s, tok) => s.api.agreeWithRecognition(tok, w.id))} />
            </Said>
          ))}
          <Body muted>If you don’t agree, leave it. Nobody is told.</Body>
        </>
      ) : null}
      {data ? (
        <>
          <SectionTitle>Finished work you were part of</SectionTitle>
          {data.finished.length ? null : (
            <EmptyState icon={<AwardIcon color={t.accent} size={36} />} title="Nothing here right now" hint="Projects and tasks appear here when they are finished, and roles after 30 days, if at least two others were part of them." />
          )}
          {data.finished.map((w) => (key(w) === open ? (
            <Recognize key={key(w)} w={w} onCancel={() => setOpen(null)}
              onSend={async (did, note, skill) => {
                const ok = await act((s, tok) => s.api.recognize(tok, { kind: w.kind, workId: w.id, did, note, ...(skill ? { skill } : {}) }));
                if (ok) setOpen(null);
              }} />
          ) : (
            <Row key={key(w)} title={w.name} subtitle={`${place(w)}${w.finishedAt ? `, ${agoWithin(w.finishedAt)}` : ''}`} onPress={() => setOpen(key(w))} />
          )))}
        </>
      ) : null}
      {data?.yours.length ? (
        <>
          <SectionTitle>Waiting for someone to agree</SectionTitle>
          {data.yours.map((w) => (
            <Said key={w.id} w={w} mine>
              <Button label="Take back" kind="secondary" onPress={() => void act((s, tok) => s.api.removeRecognition(tok, w.id))} />
            </Said>
          ))}
        </>
      ) : null}
    </Screen>
  );
}

function Said({ w, mine, children }: { w: WaitingRecognition; mine?: boolean; children: React.ReactNode }) {
  return (
    <Card>
      <CardTitle>{`${w.person.displayName}, for ${w.work.name}`}</CardTitle>
      <Note>{`${place(w.work)}. ${mine ? 'You' : w.by} said, ${agoWithin(w.createdAt)}:`}</Note>
      <Body style={{ marginTop: 10 }}>{`“${w.note}”`}</Body>
      {w.skill || w.person.agent ? <View style={{ flexDirection: 'row', flexWrap: 'wrap', marginBottom: 8 }}>{w.person.agent ? <Badge label="AI agent" tone="accent" /> : null}{w.skill ? <Badge label={w.skill} tone="accent" /> : null}</View> : null}
      <Actions>{children}</Actions>
    </Card>
  );
}

function Recognize({ w, onSend, onCancel }: { w: FinishedWork; onSend: (did: string, note: string, skill: string) => Promise<void>; onCancel: () => void }) {
  const [did, setDid] = useState<string | null>(w.people.length === 1 ? w.people[0]!.did : null);
  const [note, setNote] = useState('');
  const [skill, setSkill] = useState('');
  const [busy, setBusy] = useState(false);
  const who = w.people.find((p) => p.did === did);
  return (
    <Card>
      <CardTitle>{w.name}</CardTitle>
      {who ? (
        <>
          <Note>{place(w)}</Note>
          <View style={{ height: 14 }} />
          <Field label={`What did ${who.displayName} do?`} value={note} onChangeText={setNote} multiline maxLength={500} placeholder="In a sentence or two" />
          {who.skills.length ? <Segmented label="A skill they showed (optional)" value={skill} options={[['', 'None'], ...who.skills.map((s): [string, string] => [s, s])]} onChange={setSkill} /> : null}
          <Actions>
            <Button label={`Recognize ${who.displayName}`} busy={busy} disabled={note.trim().length < 10} onPress={() => { setBusy(true); void onSend(who.did, note.trim(), skill).finally(() => setBusy(false)); }} />
            <Button label="Cancel" kind="secondary" onPress={onCancel} />
          </Actions>
        </>
      ) : (
        <>
          <Note>Who do you want to recognize?</Note>
          <PersonPicker people={w.people.map((p) => ({ ...p, agent: p.agent || undefined }))} onPick={setDid} emptyText="" />
          <Actions><Button label="Cancel" kind="secondary" onPress={onCancel} /></Actions>
        </>
      )}
    </Card>
  );
}
