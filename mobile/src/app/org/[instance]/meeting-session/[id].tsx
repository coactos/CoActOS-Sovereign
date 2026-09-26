/**
 * One meeting occurrence: prepare the agenda beforehand, run it (agenda
 * items, "Decide now", notes, attendance, action items), then close it to
 * write the minutes, which the facilitator can sign on their phone.
 * Refreshes every few seconds while the meeting is running.
 */
import { useEffect, useState } from 'react';
import { Linking, Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { AGENDA_KINDS, MEETING_KINDS, RSVP_WORDS, type AgendaItemKind, type InstanceClient, type MeetingSessionDetail } from '@coactos/client-core';
import { artifactDigestHint } from '../../../../decision-client';
import { useOrg } from '../../../../org-context';
import { useLoad } from '../../../../use-load';
import { IS_WEB, orgParam } from '../../../../session';
import { DECISION_STATUS } from '../../../../decision-words';
import { Badge, Body, Button, Card, Checkbox, ErrorText, Field, Screen, SectionTitle, Segmented, useTheme } from '../../../../ui';

type Act = ReturnType<typeof useLoad>['act'];
type OrgApi = InstanceClient;
type Item = MeetingSessionDetail['agenda'][number];

const STATUS_WORDS: Record<string, string> = { scheduled: 'Scheduled', in_progress: 'Happening now', completed: 'Closed', cancelled: 'Cancelled' };
const ITEM_STATUS: Record<Item['status'], string> = { pending: 'To do', in_progress: 'Now', done: 'Done', deferred: 'Later' };

export default function MeetingSession() {
  const t = useTheme();
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id: string }>();
  const { data, error, act, reload, session } = useLoad((s, tok) => s.api.meetingSession(tok, id), [id]);
  const base = session ? `/org/${orgParam(session.instance)}` : '';

  const live = data?.session.status === 'in_progress';
  useEffect(() => {
    if (!live) return;
    const timer = setInterval(() => void reload(), 5000);
    return () => clearInterval(timer);
  }, [live, reload]);

  if (!data) return <Screen title="Meeting" onBack={() => router.back()}><ErrorText error={error} /></Screen>;
  const { session: s, agenda, people, you } = data;
  const open = s.status === 'scheduled' || s.status === 'in_progress';
  const runner = you.canRun && open;

  return (
    <Screen title={s.title} onBack={() => router.back()}>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', marginBottom: 6 }}>
        <Badge label={MEETING_KINDS[s.kind]} tone={s.kind === 'governance' ? 'accent' : 'muted'} />
        <Badge label={STATUS_WORDS[s.status]} tone={s.status === 'in_progress' ? 'ok' : s.status === 'cancelled' ? 'danger' : 'muted'} />
      </View>
      <Text style={{ color: t.fg, fontSize: 15 }}>
        {new Date(s.startsAt).toLocaleString(undefined, { dateStyle: 'full', timeStyle: 'short' })}
        {s.endsAt ? `–${new Date(s.endsAt).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}` : ''}
        {s.location ? ` · ${s.location}` : ''}
      </Text>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 16 }}>
        {s.videoLink && open ? <Button label="Join the video call" kind="link" onPress={() => void Linking.openURL(s.videoLink)} /> : null}
        <Button label="About this meeting" kind="link" onPress={() => router.push(`${base}/meeting/${s.meetingId}` as never)} />
      </View>
      <ErrorText error={error} />

      {runner ? (
        s.status === 'scheduled'
          ? <Button label="Start the meeting" onPress={() => void act((api, tok) => api.api.meetingSessionAction(tok, id, 'start'))} />
          : <Body muted style={{ fontSize: 13 }}>Running. Close the meeting at the end to write the minutes.</Body>
      ) : null}

      <SectionTitle>Agenda</SectionTitle>
      {!agenda.length ? <Body muted>Nothing on the agenda yet.{open ? ' Anyone invited can add an item.' : ''}</Body> : null}
      {agenda.map((a, i) => (
        <AgendaRow key={a.id} item={a} first={i === 0} last={i === agenda.length - 1} runner={runner} live={s.status === 'in_progress'} act={act}
          openDecision={(did) => router.push(`${base}/decision/${did}` as never)} openTension={(tid) => router.push(`${base}/tension/${tid}` as never)} />
      ))}
      {open ? <AddItem act={act} sessionId={id} /> : null}
      {runner && s.circleId ? (
        <Button label="Add the group’s open tensions" kind="link" onPress={() => void act((api, tok) => api.api.agendaFromTensions(tok, id))} />
      ) : null}

      {s.status === 'in_progress' && you.canRun ? <Notes data={data} act={act} sessionId={id} /> : null}
      {s.status === 'in_progress' && you.canRun ? (
        <View style={{ marginTop: 12 }}>
          <Button label="Close the meeting and write the minutes" onPress={() => void act((api, tok) => api.api.meetingSessionAction(tok, id, 'end'))} />
        </View>
      ) : null}

      {s.status === 'completed' ? <Minutes data={data} act={act} sessionId={id} onSign={(cid) => router.push(`${base}/sign/${cid}` as never)} /> : null}

      <SectionTitle>People</SectionTitle>
      {people.map((p) => (
        <View key={p.did} style={{ flexDirection: 'row', alignItems: 'center', paddingVertical: 4 }}>
          <Text style={{ color: t.fg, flex: 1 }}>{p.displayName}</Text>
          {p.attended ? <Badge label="Present" tone="ok" /> : <Badge label={RSVP_WORDS[p.rsvp]} tone={p.rsvp === 'no' ? 'danger' : 'muted'} />}
        </View>
      ))}
      <View style={{ height: 24 }} />
    </Screen>
  );
}

function AgendaRow({ item: a, first, last, runner, live, act, openDecision, openTension }: {
  item: Item; first: boolean; last: boolean; runner: boolean; live: boolean; act: Act;
  openDecision: (id: string) => void; openTension: (id: string) => void;
}) {
  const t = useTheme();
  const [outcome, setOutcome] = useState(a.outcome);
  const [editing, setEditing] = useState(false);
  const update = (body: Parameters<OrgApi['updateAgendaItem']>[2]) => act((s, tok) => s.api.updateAgendaItem(tok, a.id, body));
  return (
    <Card>
      <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap' }}>
        <Text style={{ color: t.fg, fontSize: 16, fontWeight: '600', flex: 1 }}>{a.title}</Text>
        <Badge label={AGENDA_KINDS[a.kind]} />
        <Badge label={ITEM_STATUS[a.status]} tone={a.status === 'in_progress' ? 'accent' : a.status === 'done' ? 'ok' : 'muted'} />
      </View>
      <Text style={{ color: t.muted, fontSize: 12 }}>Added by {a.proposedBy}{a.minutes ? ` · ${a.minutes} min` : ''}</Text>
      {a.description ? <Body style={{ marginTop: 4, marginBottom: 0, fontSize: 14 }}>{a.description}</Body> : null}
      {a.outcome && !editing ? <Text style={{ color: t.ok, fontSize: 14, marginTop: 4 }}>Outcome: {a.outcome}</Text> : null}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 14 }}>
        {a.tension ? <Button label="The tension" kind="link" onPress={() => openTension(a.tension!.id)} /> : null}
        {a.decision ? <Button label={`Decision · ${DECISION_STATUS[a.decision.status] ?? a.decision.status}`} kind="link" onPress={() => openDecision(a.decision!.id)} /> : null}
      </View>
      {runner ? (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 14 }}>
          {!first ? <Button label="↑" kind="link" onPress={() => void update({ move: 'up' })} /> : null}
          {!last ? <Button label="↓" kind="link" onPress={() => void update({ move: 'down' })} /> : null}
          {live && a.status !== 'in_progress' && a.status !== 'done' ? <Button label="Take it up now" kind="link" onPress={() => void update({ status: 'in_progress' })} /> : null}
          {live && a.status !== 'done' ? <Button label="Done" kind="link" onPress={() => void update({ status: 'done' })} /> : null}
          {a.status === 'pending' || a.status === 'in_progress' ? <Button label="Next time" kind="link" onPress={() => void update({ status: 'deferred' })} /> : null}
          {live ? <Button label={a.outcome ? 'Edit outcome' : 'Record outcome'} kind="link" onPress={() => { setOutcome(a.outcome); setEditing(!editing); }} /> : null}
          {live && !a.decision && a.status !== 'done' ? (
            <Button label="Decide now" kind="link" onPress={() => void act(async (s, tok) => {
              const r = await s.api.decideNow(tok, a.id);
              openDecision(r.decisionId);
            })} />
          ) : null}
        </View>
      ) : null}
      {editing ? (
        <>
          <Field label="Outcome" value={outcome} onChangeText={setOutcome} multiline maxLength={4000} />
          <Button label="Save" onPress={() => void update({ outcome }).then((ok) => ok && setEditing(false))} />
        </>
      ) : null}
    </Card>
  );
}

function AddItem({ act, sessionId }: { act: Act; sessionId: string }) {
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState<AgendaItemKind>('proposal');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [minutes, setMinutes] = useState('');
  if (!open) return <Button label="Add an agenda item" kind="secondary" onPress={() => setOpen(true)} />;
  return (
    <Card>
      <Segmented label="Kind" value={kind} onChange={setKind} options={Object.entries(AGENDA_KINDS) as Array<[AgendaItemKind, string]>} />
      <Field label="Item" value={title} onChangeText={setTitle} maxLength={200} autoFocus />
      <Field label="Details (optional)" value={description} onChangeText={setDescription} multiline maxLength={4000} />
      <Field label="Minutes needed (optional)" value={minutes} onChangeText={setMinutes} keyboardType="number-pad" maxLength={3} />
      <View style={{ flexDirection: 'row', gap: 12 }}>
        <View style={{ flex: 1 }}>
          <Button label="Add" disabled={!title.trim()} onPress={() => void act((s, tok) => s.api.addAgendaItem(tok, sessionId, {
            kind, title: title.trim(), description, minutes: minutes ? Number(minutes) : undefined,
          })).then((ok) => { if (ok) { setTitle(''); setDescription(''); setMinutes(''); setOpen(false); } })} />
        </View>
        <View style={{ flex: 1 }}><Button label="Cancel" kind="secondary" onPress={() => setOpen(false)} /></View>
      </View>
    </Card>
  );
}

function Notes({ data, act, sessionId }: { data: MeetingSessionDetail; act: Act; sessionId: string }) {
  const t = useTheme();
  const [notes, setNotes] = useState(data.session.notes);
  const [present, setPresent] = useState<string[]>(data.people.filter((p) => p.attended).map((p) => p.did));
  const [items, setItems] = useState(data.session.actionItems);
  const [newItem, setNewItem] = useState('');
  const [saved, setSaved] = useState<string | null>(null);
  const save = () => act((s, tok) => s.api.saveMeetingNotes(tok, sessionId, { notes, attendance: present, actionItems: items }))
    .then((ok) => setSaved(ok ? `Saved ${new Date().toLocaleTimeString()}` : null));
  return (
    <>
      <SectionTitle>Present</SectionTitle>
      {data.people.map((p) => (
        <Checkbox key={p.did} label={p.displayName} checked={present.includes(p.did)}
          onChange={(v) => setPresent(v ? [...present, p.did] : present.filter((d) => d !== p.did))} />
      ))}
      <SectionTitle>Notes</SectionTitle>
      <Field label="Notes (in the minutes)" value={notes} onChangeText={setNotes} multiline maxLength={50000} />
      <SectionTitle>Action items</SectionTitle>
      {items.map((x, i) => (
        <Checkbox key={i} label={x.text} checked={x.done} onChange={(v) => setItems(items.map((y, j) => (j === i ? { ...y, done: v } : y)))} />
      ))}
      <View style={{ flexDirection: 'row', gap: 12, alignItems: 'flex-end' }}>
        <View style={{ flex: 1 }}><Field label="New action item" value={newItem} onChangeText={setNewItem} maxLength={500} /></View>
        <View style={{ marginBottom: 12 }}>
          <Button label="Add" kind="secondary" disabled={!newItem.trim()} onPress={() => { setItems([...items, { text: newItem.trim(), owner: null, done: false }]); setNewItem(''); }} />
        </View>
      </View>
      <Button label="Save notes" kind="secondary" onPress={() => void save()} />
      {saved ? <Text style={{ color: t.muted, fontSize: 12 }}>{saved}</Text> : null}
    </>
  );
}

function Minutes({ data, act, sessionId, onSign }: { data: MeetingSessionDetail; act: Act; sessionId: string; onSign: (ceremonyId: string) => void }) {
  const t = useTheme();
  const { me } = useOrg();
  const m = data.session.minutes;
  const c = data.ceremony;
  if (!m) return null;
  const signer = c?.signers[0];
  const myTurn = c?.waitingFor?.did === me?.did;
  return (
    <Card>
      <Text style={{ color: t.muted, fontSize: 12 }}>MINUTES</Text>
      <Text style={{ color: t.fg, fontSize: 14, marginTop: 4 }}>
        Present: {(m.attendance ?? []).map((p: { name: string }) => p.name).join(', ') || 'not recorded'} · facilitated by {m.facilitator?.displayName}
      </Text>
      {m.notes ? <Body style={{ marginTop: 6, marginBottom: 0 }}>{m.notes}</Body> : null}
      {m.actionItems?.length ? (
        <View style={{ marginTop: 6 }}>
          {m.actionItems.map((x: { text: string; done: boolean }, i: number) => <Text key={i} style={{ color: t.fg }}>{x.done ? '✓' : '•'} {x.text}</Text>)}
        </View>
      ) : null}
      {signer?.signedAt ? (
        <Text style={{ color: t.ok, fontSize: 13, marginTop: 8 }}>✓ Signed by {signer.displayName} on {new Date(signer.signedAt).toLocaleString()}</Text>
      ) : c ? (
        <Text style={{ color: t.muted, fontSize: 13, marginTop: 8 }}>Waiting for {signer?.displayName}’s signature.</Text>
      ) : null}
      <Text style={{ color: t.muted, fontSize: 12, marginTop: 4 }}>Fingerprint: {artifactDigestHint(m)}</Text>
      {myTurn ? (IS_WEB
        ? <Body muted style={{ marginTop: 8, marginBottom: 0 }}>Sign them in the CoActOS app on your phone.</Body>
        : <Button label="Review and sign the minutes" onPress={() => onSign(c!.id)} />) : null}
      {!c && data.you.canRun ? (
        <Button label="Have the minutes signed" kind="link" onPress={() => void act((s, tok) => s.api.requestMinutesSignature(tok, sessionId))} />
      ) : null}
    </Card>
  );
}
