/** Governance metrics for the organization or one group, by month, quarter or year. */
import { useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import type { MetricsPeriod, PeriodMetrics } from '@coactos/client-core';
import { useLoad } from '../../../use-load';
import { Body, Card, ErrorText, Screen, SectionTitle, Segmented, useTheme } from '../../../ui';

type Key = keyof PeriodMetrics;
const ROWS: Array<[Key, string, (v: number) => string]> = [
  ['decisionsStarted', 'Decisions started', String],
  ['decisionsCompleted', 'Decisions made', String],
  ['avgDecisionHours', 'Average time to decide', (h) => (h < 48 ? `${h} h` : `${Math.round(h / 24)} days`)],
  ['objectionsRaised', 'Objections raised', String],
  ['objectionsResolved', 'Objections resolved', String],
  ['votesHeld', 'Quick votes', String],
  ['voteTurnout', 'Vote turnout', (v) => `${Math.round(v * 100)}%`],
  ['tensionsRaised', 'Tensions raised', String],
  ['tensionsResolved', 'Tensions resolved', String],
  ['meetingsHeld', 'Meetings held', String],
  ['meetingAttendance', 'Meeting attendance', (v) => `${Math.round(v * 100)}%`],
  ['agreementsRatified', 'Agreements ratified', String],
  ['activePeople', 'People taking part', String],
];

function label(start: string, period: MetricsPeriod) {
  const d = new Date(`${start}T00:00:00Z`);
  if (period === 'year') return String(d.getUTCFullYear());
  if (period === 'quarter') return `Q${Math.floor(d.getUTCMonth() / 3) + 1} ${d.getUTCFullYear()}`;
  return d.toLocaleDateString(undefined, { month: 'short', year: 'numeric', timeZone: 'UTC' });
}

export default function Metrics() {
  const t = useTheme();
  const router = useRouter();
  const { circleId } = useLocalSearchParams<{ circleId?: string }>();
  const [period, setPeriod] = useState<MetricsPeriod>('month');
  const { data, error } = useLoad((s, tok) => s.api.metrics(tok, { circleId: circleId || undefined, period }), [circleId, period]);

  const periods = data?.periods ?? [];
  const cur = periods[0];
  const prev = periods[1];
  const trend = (k: Key) => {
    const a = cur?.metrics[k];
    const b = prev?.metrics[k];
    if (a === null || a === undefined || b === null || b === undefined || a === b) return '';
    return a > b ? ' ↑' : ' ↓';
  };
  const cell = (v: number | null, fmt: (v: number) => string) => (v === null ? '—' : fmt(v));

  return (
    <Screen title={data?.scope ? `Metrics · ${data.scope.name}` : 'Governance metrics'} onBack={() => router.back()}>
      <ErrorText error={error} />
      {data ? (
        <Card>
          <Text style={{ color: t.muted, fontSize: 12, marginBottom: 4 }}>NOW</Text>
          <Text style={{ color: t.fg, fontSize: 15, lineHeight: 22 }}>
            {data.now.members} members · {data.now.decisionsInProgress} decisions in progress · {data.now.openTensions} open tensions{'\n'}
            {data.now.rolesFilled} of {data.now.rolesDefined} roles filled · {data.now.agreementsInForce} agreements in force
          </Text>
        </Card>
      ) : null}
      <Segmented label="Per" value={period} onChange={setPeriod} options={[['month', 'Month'], ['quarter', 'Quarter'], ['year', 'Year']]} />
      {cur ? (
        <>
          <SectionTitle>{label(cur.start, period)} so far</SectionTitle>
          {ROWS.map(([k, name, fmt]) => (
            <View key={k} style={{ flexDirection: 'row', paddingVertical: 4, borderBottomWidth: 0.5, borderColor: t.border }}>
              <Text style={{ color: t.fg, flex: 1 }}>{name}</Text>
              <Text style={{ color: t.fg, fontWeight: '600' }}>{cell(cur.metrics[k], fmt)}<Text style={{ color: t.muted }}>{trend(k)}</Text></Text>
            </View>
          ))}
          <SectionTitle>Earlier</SectionTitle>
          <ScrollView horizontal>
            <View>
              <View style={{ flexDirection: 'row' }}>
                <Text style={{ width: 170 }} />
                {periods.slice(1).map((p) => <Text key={p.start} style={{ width: 80, color: t.muted, fontSize: 12, textAlign: 'right' }}>{label(p.start, period)}</Text>)}
              </View>
              {ROWS.map(([k, name, fmt]) => (
                <View key={k} style={{ flexDirection: 'row', paddingVertical: 3 }}>
                  <Text style={{ width: 170, color: t.fg, fontSize: 13 }}>{name}</Text>
                  {periods.slice(1).map((p) => <Text key={p.start} style={{ width: 80, color: t.fg, fontSize: 13, textAlign: 'right' }}>{cell(p.metrics[k], fmt)}</Text>)}
                </View>
              ))}
            </View>
          </ScrollView>
          <Body muted style={{ fontSize: 12, marginTop: 8 }}>Past periods are kept as they were when they closed. Private tensions are never counted. Periods follow UTC.</Body>
        </>
      ) : null}
    </Screen>
  );
}
