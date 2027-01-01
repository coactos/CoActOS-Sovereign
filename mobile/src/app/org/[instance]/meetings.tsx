/** Upcoming meetings of the organization or one group, and your private calendar feed. */
import { useState } from 'react';
import { Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { MEETING_KINDS, RSVP_WORDS } from '@coactos/client-core';
import { useOrg } from '../../../org-context';
import { useLoad } from '../../../use-load';
import { orgParam } from '../../../session';
import { EmptyState, ListItem, Actions, Badge, Body, Button, ConfirmButton, Card, ErrorText, Screen, SectionTitle, useTheme } from '../../../ui';

const dayKey = (d: Date) => d.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' });
const time = (d: Date) => d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });

export default function Meetings() {
  const t = useTheme();
  const router = useRouter();
  const { circleId } = useLocalSearchParams<{ circleId?: string }>();
  const { me } = useOrg();
  const { data, error, act, session } = useLoad(async (s, tok) => ({
    ...(await s.api.meetings(tok, { circleId: circleId || undefined })),
    circle: circleId ? (await s.api.circle(tok, circleId)).circle : null,
  }), [circleId]);
  const base = session ? `/org/${orgParam(session.instance)}` : '';
  const [feed, setFeed] = useState<{ url: string | null; note: string } | null>(null);

  const occurrences = data?.occurrences ?? [];
  const days = new Map<string, typeof occurrences>();
  for (const o of occurrences) {
    const k = dayKey(new Date(o.startsAt));
    days.set(k, [...(days.get(k) ?? []), o]);
  }

  return (
    <Screen title={data?.circle ? `Meetings · ${data.circle.name}` : 'Meetings'} onBack={() => router.back()}>
      <ErrorText error={error} />
      {circleId || me?.can['meeting.schedule'] ? <Button label="Schedule a meeting" onPress={() => router.push(`${base}/new-meeting${circleId ? `?circleId=${circleId}` : ''}` as never)} /> : null}
      {data && !occurrences.length ? <EmptyState title="Nothing scheduled in the next two months" /> : null}
      {[...days.entries()].map(([day, list]) => (
        <View key={day}>
          <SectionTitle>{day}</SectionTitle>
          {list.map((o) => (
            <ListItem key={`${o.meetingId}${o.occurrenceStart}`} dim={o.cancelled} onPress={() => router.push(`${base}/meeting/${o.meetingId}` as never)}>
              <Text style={{ color: t.fg, fontSize: 16, fontWeight: '600', textDecorationLine: o.cancelled ? 'line-through' : 'none' }}>
                {time(new Date(o.startsAt))}{o.endsAt ? `–${time(new Date(o.endsAt))}` : ''} · {o.title}
              </Text>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', marginTop: 4, alignItems: 'center' }}>
                <Badge label={MEETING_KINDS[o.kind]} tone={o.kind === 'governance' ? 'accent' : 'muted'} />
                {o.cancelled ? <Badge label="Cancelled" tone="danger" /> : null}
                {o.sessionStatus === 'in_progress' ? <Badge label="Happening now" tone="ok" /> : null}
                {o.sessionStatus === 'completed' ? <Badge label="Minutes" tone="ok" /> : null}
                <Text style={{ color: t.muted, fontSize: 14 }}>
                  {o.circleName && !circleId ? `${o.circleName} · ` : ''}{o.location ? `${o.location} · ` : ''}{o.myRsvp ? RSVP_WORDS[o.myRsvp] : ''}
                </Text>
              </View>
            </ListItem>
          ))}
        </View>
      ))}

      <SectionTitle>In your calendar</SectionTitle>
      <Card>
        <Body muted style={{ fontSize: 14 }}>
          Subscribe to a private feed of the meetings you can see (Apple Calendar, Google Calendar, Outlook). The address is the key: keep it to yourself.
        </Body>
        {feed?.url ? (
          <>
            <Text selectable style={{ color: t.fg, fontFamily: 'Courier', fontSize: 14, marginVertical: 8 }}>{feed.url.replace(/^https?:/, 'webcal:')}</Text>
            <Body muted style={{ fontSize: 14 }}>Shown once. Copy it into your calendar app now.</Body>
          </>
        ) : feed?.note ? <Body muted style={{ fontSize: 14 }}>You already have a feed. {feed.note}</Body> : null}
        <Actions>
          <Button label={feed && !feed.url ? 'Get a new address' : 'Get the address'} kind="link"
            onPress={() => void act(async (s, tok) => setFeed(await s.api.calendarFeed(tok, Boolean(feed && !feed.url))))} />
          {feed ? <ConfirmButton label="Stop the feed" question="Stop the feed? Calendar apps that use its address no longer get your meetings." yes="Stop the feed" onConfirm={() => void act(async (s, tok) => { await s.api.removeCalendarFeed(tok); setFeed(null); })} /> : null}
        </Actions>
      </Card>
    </Screen>
  );
}
