/** The Decision Log of a Space, team, project or the organization: what was decided, and the tasks that follow until they move to a board. */
import { useState } from 'react';
import { Text } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { ORG_SCOPE, TEMPLATE_BY_TYPE, type DecisionType } from '@coactos/client-core';
import { BoardColumns } from '../../../board-columns';
import { useOrg } from '../../../org-context';
import { orgParam } from '../../../session';
import { useLoad } from '../../../use-load';
import { ago, Badge, Body, Button, CardTitle, EmptyState, ErrorText, ListItem, Note, Screen, SectionTitle } from '../../../ui';

const PART = 20;

export default function DecisionLogScreen() {
  const router = useRouter();
  const { circleId } = useLocalSearchParams<{ circleId?: string }>();
  const scope = circleId || ORG_SCOPE;
  const { me } = useOrg();
  const { data, error, act, session } = useLoad(async (s, tok) => {
    const [log, circle] = await Promise.all([s.api.decisionLog(tok, scope), scope === ORG_SCOPE ? null : s.api.circle(tok, scope)]);
    return { ...log, name: circle?.circle.name ?? null };
  }, [scope]);
  const [parts, setParts] = useState(1);
  const [notice, setNotice] = useState<string | null>(null);
  const base = session ? `/org/${orgParam(session.instance)}` : '';
  const tasks = data?.workboard.taskPositions.length ?? 0;
  return (
    <Screen title={`Decision Log${data ? ` · ${data.name ?? me?.org.name ?? ''}` : ''}`} onBack={() => router.back()} wide>
      <ErrorText error={error} />
      {notice ? <Body>{notice}</Body> : null}
      {data ? (
        <>
          <SectionTitle>Tasks from decisions</SectionTitle>
          {tasks ? (
            <>
              <Body muted>Open a task to move it to one of your workboards, or keep working on it here.</Body>
              <BoardColumns board={data.workboard} openTask={(id) => router.push(`${base}/task/${id}?circleId=${scope}` as never)}
                move={(taskId, columnId, position) => void act(async (s, tok) => {
                  const r = await s.api.moveTaskOnBoard(tok, scope, data.workboard.id, taskId, columnId, position);
                  setNotice(r.request ? `“${r.task.name}” is waiting for approval to be finished. It stays here until then.` : null);
                })} />
            </>
          ) : <EmptyState title="No tasks here" hint="Tasks you add when a decision is made land here first. From here they can move to a workboard." />}
          <SectionTitle>{`Decided${data.decisions.length ? ` (${data.decisions.length})` : ''}`}</SectionTitle>
          {data.decisions.length ? data.decisions.slice(0, parts * PART).map((d) => (
            <ListItem key={d.id} onPress={() => router.push(`${base}/decision/${d.id}` as never)}>
              <CardTitle>{d.title}</CardTitle>
              {d.outcome !== d.title ? <Text numberOfLines={3} style={{ fontSize: 16, lineHeight: 22, marginTop: 2 }}>{d.outcome}</Text> : null}
              <Note>{TEMPLATE_BY_TYPE[d.decisionType as DecisionType]?.name ?? ''} · {ago(d.completedAt)}</Note>
              {d.tasks ? <Badge label={`${d.tasksDone} of ${d.tasks} ${d.tasks === 1 ? 'task' : 'tasks'} done`} tone={d.tasksDone === d.tasks ? 'ok' : 'accent'} /> : null}
            </ListItem>
          )) : <EmptyState title="Nothing decided yet" hint="Every decision is kept here once its record is signed, with or without tasks." />}
          {data.decisions.length > parts * PART ? <Button label="Show more" kind="secondary" onPress={() => setParts(parts + 1)} /> : null}
        </>
      ) : null}
    </Screen>
  );
}
