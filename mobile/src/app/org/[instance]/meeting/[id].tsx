/**
 * One meeting (the series): when and where, who is coming, the next
 * occurrences (open one to prepare its agenda or run it), and past minutes.
 */
import { useState } from 'react';
import { Linking, Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { MEETING_KINDS, RSVP_WORDS, describeRecurrence, wallTime, zonedInstant, type Rsvp } from '@coactos/client-core';
import { useOrg } from '../../../../org-context';
import { useLoad } from '../../../../use-load';
import { orgParam } from '../../../../session';
import { Actions, Badge, Body, Button, ConfirmButton, Card, ErrorText, Field, Screen, SectionTitle, useTheme } from '../../../../ui';

const when = (iso: string, opts: Intl.DateTimeFormatOptions = { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) =>
  new Date(iso).toLocaleString(undefined, opts);
const pad = (n: number) => String(n).padStart(2, '0');

export default function Meeting() {
  const t = useTheme();
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id: string }>();
  const { me } = useOrg();
  const { data, error, act, session } = useLoad((s, tok) => s.api.meeting(tok, id), [id]);
  const base = session ? `/org/${orgParam(session.instance)}` : '';
  const [moving, setMoving] = useState<string | null>(null);

  if (!data) return <Screen title="Meeting" onBack={() => router.back()}><ErrorText error={error} /></Screen>;
  const { meeting: m, participants, upcoming, past, you } = data;
  const cancelled = m.status === 'cancelled';
  const openSession = (occurrenceStart: string) => void act(async (s, tok) => {
    const r = await s.api.openMeetingSession(tok, id, occurrenceStart);
    router.push(`${base}/meeting-session/${r.session.id}` as never);
  });
  const counts = participants.reduce<Record<string, number>>((a, p) => ({ ...a, [p.rsvp]: (a[p.rsvp] ?? 0) + 1 }), {});

  return (
    <Screen title={m.title} onBack={() => router.back()}>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', marginBottom: 8 }}>
        <Badge label={MEETING_KINDS[m.kind]} tone={m.kind === 'governance' ? 'accent' : 'muted'} />
        {cancelled ? <Badge label="Cancelled" tone="danger" /> : null}
        {m.circleName ? <Badge label={m.circleName} /> : <Badge label={m.audience === 'org' ? 'Everyone' : 'Invited people'} />}
      </View>
      <Card>
        <Text style={{ color: t.fg, fontSize: 16 }}>
          {describeRecurrence(m.recurrence)}{m.recurrence ? ' from ' : ', '}{when(m.startsAt, { dateStyle: 'full', timeStyle: 'short' })}
          {m.durationMinutes ? ` · ${m.durationMinutes} min` : ''}
        </Text>
        <Text style={{ color: t.muted, fontSize: 14, marginTop: 2 }}>
          Time zone {m.timezone} · organized by {m.organizer.displayName}{m.facilitator ? ` · facilitated by ${m.facilitator.displayName}` : ''}
          {m.reminderMinutes ? ` · reminder ${m.reminderMinutes >= 60 ? `${m.reminderMinutes / 60} h` : `${m.reminderMinutes} min`} before` : ''}
        </Text>
        {m.location ? <Text style={{ color: t.fg, marginTop: 6 }}>Where: {m.location}</Text> : null}
        {m.videoLink ? <Button label="Join the video call" kind="link" onPress={() => void Linking.openURL(m.videoLink)} /> : null}
        {m.description ? <Body style={{ marginTop: 6, marginBottom: 0 }}>{m.description}</Body> : null}
      </Card>
      <ErrorText error={error} />

      {!cancelled ? (
        <>
          <Text style={{ color: t.fg, fontWeight: '600', marginTop: 4 }}>Are you coming{m.recurrence ? ' (usually)' : ''}? {you.rsvp ? `· ${RSVP_WORDS[you.rsvp]}` : ''}</Text>
          <View style={{ flexDirection: 'row', gap: 8 }}>
            {(['yes', 'maybe', 'no'] as const).map((r) => (
              <View key={r} style={{ flex: 1 }}>
                <Button label={RSVP_WORDS[r]} kind={you.rsvp === r ? 'primary' : 'secondary'} onPress={() => void act((s, tok) => s.api.rsvp(tok, id, r))} />
              </View>
            ))}
          </View>
        </>
      ) : null}

      {upcoming.length ? <SectionTitle>{m.recurrence ? 'Next meetings' : 'When'}</SectionTitle> : null}
      {upcoming.map((o) => (
        <View key={o.occurrenceStart} style={{ paddingVertical: 8, borderBottomWidth: 0.5, borderColor: t.border }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap' }}>
            <Text style={{ color: t.fg, fontSize: 15, fontWeight: '600', flex: 1, textDecorationLine: o.cancelled ? 'line-through' : 'none' }}>
              {when(o.startsAt)}{o.startsAt !== o.occurrenceStart && !o.cancelled ? ' (moved)' : ''}
            </Text>
            {o.cancelled ? <Badge label="Cancelled" tone="danger" /> : null}
            {o.sessionStatus === 'in_progress' ? <Badge label="Happening now" tone="ok" /> : null}
            {o.myRsvp ? <Badge label={RSVP_WORDS[o.myRsvp]} /> : null}
          </View>
          {!o.cancelled ? (
            <Actions>
              <Button label={o.sessionStatus === 'in_progress' ? 'Join' : 'Agenda'} kind="link" onPress={() => openSession(o.occurrenceStart)} />
              {m.recurrence ? (['yes', 'no'] as Rsvp[]).map((r) => (
                <Button key={r} label={r === 'yes' ? 'Going this time' : 'Not this time'} kind="link"
                  onPress={() => void act((s, tok) => s.api.rsvp(tok, id, r as 'yes' | 'no', o.occurrenceStart))} />
              )) : null}
              {you.canRun && o.sessionStatus !== 'in_progress' ? <Button label="Move" kind="link" onPress={() => setMoving(moving === o.occurrenceStart ? null : o.occurrenceStart)} /> : null}
              {you.canRun && m.recurrence && o.sessionStatus !== 'in_progress' ? (
                <ConfirmButton label="Cancel this one" question={`Cancel “${m.title}” on ${new Date(o.startsAt).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' })}? The other meetings in the series stay.`} yes="Cancel this one" no="Keep it" onConfirm={() => void act(async (s, tok) => {
                  const r = await s.api.openMeetingSession(tok, id, o.occurrenceStart);
                  await s.api.changeMeetingSession(tok, r.session.id, { cancel: true });
                })} />
              ) : null}
            </Actions>
          ) : null}
          {moving === o.occurrenceStart ? (
            <MoveForm startsAt={o.startsAt} timezone={m.timezone} onMove={(startsAt) => act(async (s, tok) => {
              const r = await s.api.openMeetingSession(tok, id, o.occurrenceStart);
              await s.api.changeMeetingSession(tok, r.session.id, { startsAt });
            }).then((ok) => ok && setMoving(null))} />
          ) : null}
        </View>
      ))}

      {past.length ? (
        <>
          <SectionTitle>Minutes</SectionTitle>
          {past.map((p) => (
            <Button key={p.sessionId} kind="link" label={when(p.occurrenceStart, { dateStyle: 'medium' })} onPress={() => router.push(`${base}/meeting-session/${p.sessionId}` as never)} />
          ))}
        </>
      ) : null}

      <SectionTitle>People ({counts.yes ?? 0} going{counts.maybe ? `, ${counts.maybe} maybe` : ''}{counts.no ? `, ${counts.no} not` : ''})</SectionTitle>
      {participants.map((p) => (
        <View key={p.did} style={{ flexDirection: 'row', alignItems: 'center', paddingVertical: 4 }}>
          <Text style={{ color: t.fg, flex: 1 }}>{p.displayName}{p.did === me?.did ? ' (you)' : ''}</Text>
          <Badge label={RSVP_WORDS[p.rsvp]} tone={p.rsvp === 'yes' ? 'ok' : p.rsvp === 'no' ? 'danger' : 'muted'} />
        </View>
      ))}

      {you.canRun && !cancelled ? (
        <View style={{ marginTop: 16, marginBottom: 24 }}>
          <ConfirmButton label={m.recurrence ? 'Cancel the whole series' : 'Cancel the meeting'} kind="secondary"
            question={m.recurrence ? `Cancel every coming “${m.title}”? Everyone invited is told. It cannot be brought back.` : `Cancel “${m.title}”? Everyone invited is told. It cannot be brought back.`}
            yes={m.recurrence ? 'Cancel the series' : 'Cancel the meeting'} no="Keep it" onConfirm={() => void act((s, tok) => s.api.cancelMeeting(tok, id))} />
        </View>
      ) : null}
    </Screen>
  );
}

function MoveForm({ startsAt, timezone, onMove }: { startsAt: string; timezone: string; onMove: (startsAt: string) => Promise<unknown> }) {
  const t = useTheme();
  const w = wallTime(new Date(startsAt), timezone);
  const [date, setDate] = useState(`${w.y}-${pad(w.mo)}-${pad(w.d)}`);
  const [clock, setClock] = useState(`${pad(w.h)}:${pad(w.mi)}`);
  const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date.trim());
  const c = /^(\d{1,2}):(\d{2})$/.exec(clock.trim());
  const at = d && c ? zonedInstant({ y: +d[1], mo: +d[2], d: +d[3], h: +c[1], mi: +c[2], s: 0 }, timezone) : null;
  return (
    <View style={{ marginTop: 6 }}>
      <View style={{ flexDirection: 'row', gap: 12 }}>
        <View style={{ flex: 3 }}><Field label={`New date (${timezone})`} value={date} onChangeText={setDate} autoCapitalize="none" /></View>
        <View style={{ flex: 2 }}><Field label="Time" value={clock} onChangeText={setClock} autoCapitalize="none" /></View>
      </View>
      <Text style={{ color: t.muted, fontSize: 14, marginBottom: 6 }}>Everyone invited is told.</Text>
      <Button label="Move it" disabled={!at || Number.isNaN(at.getTime())} onPress={() => void onMove(at!.toISOString())} />
    </View>
  );
}
