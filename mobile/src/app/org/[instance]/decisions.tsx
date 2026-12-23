/** Decisions in the organization or one group: running, drafts, and decided. */
import { Fragment } from 'react';
import { Pressable, Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { TEMPLATE_BY_TYPE, type DecisionSummary } from '@coactos/client-core';
import { useOrg } from '../../../org-context';
import { useLoad } from '../../../use-load';
import { orgParam } from '../../../session';
import { DECISION_STATUS } from '../../../decision-words';
import { Badge, Body, Button, ErrorText, Screen, SectionTitle, useTheme } from '../../../ui';

export default function Decisions() {
  const t = useTheme();
  const router = useRouter();
  const { circleId } = useLocalSearchParams<{ circleId?: string }>();
  const { me } = useOrg();
  const { data, error, session } = useLoad(async (s, tok) => {
    const [list, circle] = await Promise.all([
      s.api.decisions(tok, { circleId: circleId || undefined }),
      circleId ? s.api.circle(tok, circleId) : Promise.resolve(null),
    ]);
    return { ...list, circle };
  }, [circleId]);
  const base = session ? `/org/${orgParam(session.instance)}` : '';
  const all = data?.decisions ?? [];
  const groups: Array<[string, DecisionSummary[]]> = [
    ['Running', all.filter((d) => ['active', 'paused', 'finalizing'].includes(d.status))],
    ['Drafts', all.filter((d) => d.status === 'draft')],
    ['Decided', all.filter((d) => d.status === 'completed')],
  ];

  return (
    <Screen title={data?.circle ? `Decisions · ${data.circle.circle.name}` : 'Decisions'} onBack={() => router.back()}>
      <ErrorText error={error} />
      {circleId || me?.can['decision.start'] ? <Button label="Propose something" onPress={() => router.push(`${base}/new-decision${circleId ? `?circleId=${circleId}` : ''}` as never)} /> : null}
      {data && !all.length ? <Body muted style={{ marginTop: 12 }}>No decisions yet.</Body> : null}
      {groups.filter(([, list]) => list.length).map(([title, list]) => (
        <Fragment key={title}>
          <SectionTitle>{title}</SectionTitle>
          {list.map((d) => (
            <Pressable key={d.id} accessibilityRole="button" onPress={() => router.push(`${base}/decision/${d.id}` as never)}
              style={{ paddingVertical: 10, borderBottomWidth: 0.5, borderColor: t.border }}>
              <Text style={{ color: t.fg, fontSize: 16, fontWeight: '600' }}>{d.title}</Text>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', marginTop: 4, alignItems: 'center' }}>
                <Badge label={TEMPLATE_BY_TYPE[d.decisionType].name} />
                <Badge label={DECISION_STATUS[d.status]} tone={d.status === 'completed' ? 'ok' : d.status === 'active' ? 'accent' : 'muted'} />
                {d.mode === 'realtime' ? <Badge label="Live" tone="accent" /> : null}
                <Text style={{ color: t.muted, fontSize: 13 }}>
                  {d.circleName && !circleId ? `${d.circleName} · ` : ''}{d.proposedBy}{d.currentStep ? ` · ${d.currentStep}` : ''}
                </Text>
              </View>
            </Pressable>
          ))}
        </Fragment>
      ))}
    </Screen>
  );
}
