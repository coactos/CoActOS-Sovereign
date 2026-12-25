/** Schedule a meeting for a group, the whole organization, or named people; once or repeating. */
import { useMemo, useState } from 'react';
import { Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { peopleOnly, MEETING_KINDS, describeRecurrence, isTimeZone, wallTime, zonedInstant, type MeetingKind, type Recurrence } from '@coactos/client-core';
import { useOrg } from '../../../org-context';
import { useLoad } from '../../../use-load';
import { orgParam } from '../../../session';
import { Badge, Body, Button, ErrorText, Field, PersonPicker, Screen, Segmented, useTheme } from '../../../ui';

const REPEATS: Array<[string, string]> = [['once', 'Once'], ['daily', 'Daily'], ['weekly', 'Weekly'], ['fortnightly', 'Every 2 weeks'], ['monthly', 'Monthly']];
const recurrenceFor = (r: string): Recurrence | null =>
  r === 'once' ? null : r === 'fortnightly' ? { freq: 'weekly', interval: 2 } : { freq: r as Recurrence['freq'] };
const pad = (n: number) => String(n).padStart(2, '0');

export default function NewMeeting() {
  const t = useTheme();
  const router = useRouter();
  const { circleId, tensionId } = useLocalSearchParams<{ circleId?: string; tensionId?: string }>();
  const { session, me } = useOrg();
  const { data } = useLoad(async (s, tok) => ({
    circle: circleId ? (await s.api.circle(tok, circleId)).circle : null,
    members: peopleOnly((await s.api.members(tok)).members),
    tension: tensionId ? (await s.api.tension(tok, tensionId)).tension : null,
  }), [circleId, tensionId]);

  const localZone = useMemo(() => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC', []);
  const tomorrow = useMemo(() => wallTime(new Date(Date.now() + 86_400_000), localZone), [localZone]);
  const [kind, setKind] = useState<MeetingKind>(circleId ? 'governance' : 'other');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [date, setDate] = useState(`${tomorrow.y}-${pad(tomorrow.mo)}-${pad(tomorrow.d)}`);
  const [clock, setClock] = useState('18:00');
  const [duration, setDuration] = useState('60');
  const [timezone, setTimezone] = useState(localZone);
  const [repeat, setRepeat] = useState('once');
  const [location, setLocation] = useState('');
  const [videoLink, setVideoLink] = useState('');
  const [reminder, setReminder] = useState('30');
  const [audience, setAudience] = useState<'group' | 'org' | 'people'>(circleId ? 'group' : 'org');
  const [people, setPeople] = useState<Array<{ did: string; displayName: string }>>([]);
  const [facilitator, setFacilitator] = useState<{ did: string; displayName: string } | null>(null);
  const [pickingFacilitator, setPickingFacilitator] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const startsAt = useMemo(() => {
    const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date.trim());
    const c = /^(\d{1,2}):(\d{2})$/.exec(clock.trim());
    if (!d || !c || !isTimeZone(timezone)) return null;
    const at = zonedInstant({ y: +d[1], mo: +d[2], d: +d[3], h: +c[1], mi: +c[2], s: 0 }, timezone);
    return Number.isNaN(at.getTime()) ? null : at;
  }, [date, clock, timezone]);
  const recurrence = recurrenceFor(repeat);

  const create = async () => {
    if (!session || !startsAt) return;
    setBusy(true);
    setError(null);
    try {
      const r = await session.api.scheduleMeeting(await session.token(), {
        circleId: audience === 'group' ? circleId : null, audience: audience === 'people' ? 'people' : audience === 'org' ? 'org' : undefined,
        people: audience === 'people' ? people.map((p) => p.did) : undefined, tensionId: tensionId || undefined,
        kind, title: title.trim() || data?.tension?.title || '', description, startsAt: startsAt.toISOString(), durationMinutes: Number(duration),
        timezone, recurrence, location, videoLink: videoLink.trim(), facilitator: facilitator?.did, reminderMinutes: Number(reminder),
      });
      router.replace(`/org/${orgParam(session.instance)}/meeting/${r.meeting.id}` as never);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  const others = (data?.members ?? []).filter((p) => p.did !== me?.did);
  return (
    <Screen title={data?.circle ? `Meeting of ${data.circle.name}` : 'Schedule a meeting'} onBack={() => router.back()}>
      {data?.tension ? <Body muted>About the tension “{data.tension.title}”.</Body> : null}
      <Segmented label="Kind" value={kind} onChange={setKind} options={Object.entries(MEETING_KINDS) as Array<[MeetingKind, string]>} />
      <Field label="Title" value={title} onChangeText={setTitle} maxLength={200} placeholder={data?.tension?.title ?? (kind === 'governance' ? 'Governance meeting' : '')} />
      <Field label="What is it for? (optional)" value={description} onChangeText={setDescription} multiline maxLength={8000} />
      <View style={{ flexDirection: 'row', gap: 12 }}>
        <View style={{ flex: 3 }}><Field label="Date (YYYY-MM-DD)" value={date} onChangeText={setDate} autoCapitalize="none" /></View>
        <View style={{ flex: 2 }}><Field label="Time (HH:MM)" value={clock} onChangeText={setClock} autoCapitalize="none" /></View>
      </View>
      <Field label="Time zone" value={timezone} onChangeText={setTimezone} autoCapitalize="none" autoCorrect={false} />
      <Text style={{ color: startsAt ? t.muted : t.danger, fontSize: 14, marginTop: -6, marginBottom: 8 }}>
        {startsAt ? `${startsAt.toLocaleString(undefined, { dateStyle: 'full', timeStyle: 'short' })} your time` : 'Enter a valid date, time and time zone (e.g. Europe/Oslo).'}
      </Text>
      <Segmented label="Length" value={duration} onChange={setDuration} options={[['30', '30 min'], ['60', '1 h'], ['90', '1½ h'], ['120', '2 h']]} />
      <Segmented label="Repeats" value={repeat} onChange={setRepeat} options={REPEATS} />
      {recurrence ? <Body muted style={{ fontSize: 14 }}>{describeRecurrence(recurrence)}, at the same local time.</Body> : null}
      <Field label="Where (optional)" value={location} onChangeText={setLocation} maxLength={300} />
      <Field label="Video link (optional, https://…)" value={videoLink} onChangeText={setVideoLink} autoCapitalize="none" keyboardType="url" maxLength={500} />
      <Segmented label="Reminder" value={reminder} onChange={setReminder} options={[['0', 'None'], ['15', '15 min'], ['30', '30 min'], ['60', '1 h'], ['1440', '1 day']]} />

      <Segmented label="Who is invited" value={audience} onChange={setAudience}
        options={[...(circleId ? [['group', 'The group'] as ['group', string]] : []), ['org', 'Everyone'], ['people', 'Chosen people']]} />
      {audience === 'people' ? (
        <>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', marginBottom: 6 }}>
            {people.map((p) => <Badge key={p.did} label={`${p.displayName} ✕`} />)}
          </View>
          <PersonPicker people={others.filter((o) => !people.some((p) => p.did === o.did))} emptyText="Everyone is invited."
            onPick={(did) => setPeople([...people, others.find((o) => o.did === did)!])} />
          {people.length ? <Button label="Clear" kind="link" onPress={() => setPeople([])} /> : null}
        </>
      ) : null}

      <Text style={{ color: t.fg, marginTop: 8 }}>Facilitator: {facilitator ? facilitator.displayName : 'you'}</Text>
      {pickingFacilitator ? (
        <PersonPicker people={others} emptyText="Nobody else yet." onPick={(did) => { setFacilitator(others.find((o) => o.did === did) ?? null); setPickingFacilitator(false); }} />
      ) : <Button label={facilitator ? 'Change' : 'Someone else facilitates'} kind="link" onPress={() => setPickingFacilitator(true)} />}

      <ErrorText error={error} />
      <View style={{ marginBottom: 24 }}>
        <Button label="Schedule" onPress={create} busy={busy}
          disabled={!startsAt || !(title.trim() || data?.tension) || (audience === 'people' && !people.length)} />
      </View>
    </Screen>
  );
}
