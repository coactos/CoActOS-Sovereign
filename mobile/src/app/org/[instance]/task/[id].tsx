/** Create or edit a task: what needs doing, who does it and by when. Also where it lives, and the decision it follows from. */
import { useEffect, useState } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import type { Task, TaskInput, TaskPriority } from '@coactos/client-core';
import { ORG_SCOPE, PRIORITIES } from '@coactos/client-core';
import { taskNote } from '../../../../agent-words';
import { BoardIcon, DecisionsIcon } from '../../../../icons';
import { orgParam } from '../../../../session';
import { TaskComments } from '../../../../task-comments';
import { useLoad } from '../../../../use-load';
import { Actions, Body, Button, Card, Checkbox, ErrorText, Field, Row, Screen, SectionTitle, Segmented, useTheme } from '../../../../ui';

export default function TaskScreen() {
  const t = useTheme();
  const router = useRouter();
  const { id, circleId: scopeParam, boardId, columnId, decisionId, roleId: roleParam } = useLocalSearchParams<{ roleId?: string; id: string; circleId?: string; boardId?: string; columnId?: string; decisionId?: string }>();
  const circleId = scopeParam || ORG_SCOPE;
  const isNew = id === 'new';

  const { data, error, act, session } = useLoad(async (s, tok) => {
    const [members, me, existing, roles, agents] = await Promise.all([
      circleId === ORG_SCOPE ? s.api.members(tok).then((m) => m.members) : s.api.circle(tok, circleId).then((c) => c.members),
      s.api.me(tok),
      isNew ? null : s.api.task(tok, circleId, id).then((r) => r.task),
      s.api.roles(tok, { circleId }).then((r) => r.roles),
      s.api.agents(tok).then((r) => r.agents, () => []), // only to say what to expect of them
    ]);
    return { members, meDid: me.did, existing, roles, agents };
  }, [id, circleId]);
  const base = session ? `/org/${orgParam(session.instance)}` : '';

  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [goals, setGoals] = useState('');
  const [definitionOfDone, setDefinitionOfDone] = useState('');
  const [priority, setPriority] = useState<TaskPriority>('medium');
  const [estimatedHours, setEstimatedHours] = useState('');
  const [dueDate, setDueDate] = useState('');
  const [tags, setTags] = useState('');
  const [assignees, setAssignees] = useState<string[]>([]);
  const [roleId, setRoleId] = useState<string | null>(roleParam ?? null);
  const [more, setMore] = useState(false);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    const e = data?.existing as Task | null | undefined;
    if (!e) return;
    setName(e.name); setDescription(e.description); setGoals(e.goals); setDefinitionOfDone(e.definitionOfDone);
    setPriority(e.priority); setEstimatedHours(e.estimatedHours?.toString() ?? '');
    setDueDate(e.dueDate?.slice(0, 10) ?? ''); setTags(e.tags.join(', ')); setAssignees(e.assignees.map((a) => a.did)); setRoleId(e.roleId ?? null);
    setMore(Boolean(e.goals || e.definitionOfDone || e.estimatedHours || e.tags.length));
  }, [data?.existing]);

  const toggle = (did: string) => setAssignees((xs) => (xs.includes(did) ? xs.filter((x) => x !== did) : [...xs, did]));

  const save = () => {
    const body: TaskInput = {
      name: name.trim(), description: description.trim(), goals: goals.trim(), definitionOfDone: definitionOfDone.trim(),
      priority, assignees, roleId, estimatedHours: estimatedHours.trim() ? Number(estimatedHours) : null, dueDate: dueDate.trim() || null,
      tags: tags.split(',').map((s) => s.trim()).filter(Boolean),
      ...(isNew && boardId ? { workboardId: boardId, columnId } : {}),
      ...(isNew && roleParam ? { makeBoard: true } : {}),
      ...(isNew && decisionId ? { decisionId } : {}),
    };
    return act((s, tok) => (isNew ? s.api.createTask(tok, circleId, body) : s.api.updateTask(tok, circleId, id, body)))
      .then((ok) => { if (ok) router.back(); });
  };
  const archive = () => act((s, tok) => s.api.setTaskArchived(tok, circleId, id, true)).then((ok) => ok && router.back());
  const remove = async () => {
    if (!session) return;
    // Not through `act`: there is nothing left to load afterwards.
    const ok = await act(async (s, tok) => { await s.api.deleteTask(tok, circleId, id); router.back(); });
    if (!ok) setDeleting(false);
  };
  const existing = data?.existing as Task | null | undefined;

  return (
    <Screen title={isNew ? 'New task' : 'Task'} onBack={() => router.back()}>
      <ErrorText error={error} />
      {existing?.decisionId ? (
        <Row icon={<DecisionsIcon color={t.accent} size={20} />} title="From a decision" subtitle="Open what was decided" onPress={() => router.push(`${base}/decision/${existing.decisionId}` as never)} />
      ) : null}
      <Field label="What needs doing?" value={name} onChangeText={setName} placeholder="Make the posters" />
      <Field label="Details" value={description} onChangeText={setDescription} multiline />
      <Field label="Due date" value={dueDate} onChangeText={setDueDate} placeholder="YYYY-MM-DD" />
      <Segmented label="Priority" value={priority} options={PRIORITIES.map((p) => [p, p[0].toUpperCase() + p.slice(1)] as [TaskPriority, string])} onChange={setPriority} />
      <SectionTitle>Who does it</SectionTitle>
      {data?.members.length ? (
        <Card>
          {data.members.map((m) => (
            <Checkbox key={m.did} label={`${m.displayName}${m.did === data.meDid ? ' (you)' : m.agent ? ' (AI agent)' : ''}`} checked={assignees.includes(m.did)} onChange={() => toggle(m.did)} />
          ))}
          {data.agents.filter((a) => assignees.includes(a.did)).map((a) => taskNote(a)).filter(Boolean).map((note) => <Body key={note} muted style={{ marginTop: 8, marginBottom: 0 }}>{note}</Body>)}
        </Card>
      ) : <Body muted>No members to assign.</Body>}
      {data?.roles.length ? (
        <>
          <SectionTitle>Or a role</SectionTitle>
          <Body muted>Whoever holds the role does the task, now and later.</Body>
          <Card>
            {data.roles.map((r) => (
              <Checkbox key={r.id} label={`${r.name}${r.holders.length ? ` (${r.holders.map((h) => h.displayName).join(', ')})` : ' (nobody yet)'}`} checked={roleId === r.id} onChange={(on) => setRoleId(on ? r.id : null)} />
            ))}
          </Card>
        </>
      ) : null}
      {more ? (
        <>
          <SectionTitle>More detail</SectionTitle>
          <Field label="Goals" value={goals} onChangeText={setGoals} placeholder="What this task aims to achieve" multiline />
          <Field label="Definition of done" value={definitionOfDone} onChangeText={setDefinitionOfDone} placeholder="How you know it is finished" multiline />
          <Field label="Estimated hours" value={estimatedHours} onChangeText={setEstimatedHours} keyboardType="numeric" placeholder="2" />
          <Field label="Tags (comma-separated)" value={tags} onChangeText={setTags} placeholder="posters, printing" />
        </>
      ) : null}
      <Button label={isNew ? 'Create task' : 'Save changes'} onPress={save} disabled={!name.trim()} />
      {more ? null : <Button label="Add more detail" kind="link" onPress={() => setMore(true)} />}
      {!isNew ? (
        <>
          <TaskComments circleId={circleId} taskId={id} />
          <MoveToBoard circleId={circleId} taskId={id} boardId={boardId} onMoved={() => router.back()} />
          <SectionTitle>Put it away</SectionTitle>
          {deleting ? (
            <Card>
              <Body>Delete this task for everyone? It cannot be brought back.</Body>
              <Actions>
                <Button label="Delete" kind="danger" onPress={() => void remove()} />
                <Button label="Keep it" kind="link" onPress={() => setDeleting(false)} />
              </Actions>
            </Card>
          ) : (
            <>
              <Button label="Archive" kind="link" onPress={archive} />
              <Button label="Delete" kind="danger" onPress={() => setDeleting(true)} />
            </>
          )}
        </>
      ) : null}
    </Screen>
  );
}

/** Any board of a group the person is in; a task in the Decision Log starts its way here. */
function MoveToBoard({ circleId, taskId, boardId, onMoved }: { circleId: string; taskId: string; boardId?: string; onMoved: () => void }) {
  const t = useTheme();
  const { data, error, act } = useLoad((s, tok) => s.api.myWorkboards(tok), []);
  const [open, setOpen] = useState(false);
  // The boards of the task's own group first.
  const boards = (data?.workboards ?? []).filter((w) => w.id !== boardId).sort((a, b) => Number(b.circleId === circleId) - Number(a.circleId === circleId));
  if (!data) return <ErrorText error={error} />;
  return (
    <>
      <SectionTitle>Move to a board</SectionTitle>
      <ErrorText error={error} />
      {!boards.length ? <Body muted>{boardId ? 'There is no other board you can move it to.' : 'None of your Spaces, teams or projects has a workboard yet. The task can stay in the Decision Log.'}</Body>
        : open ? boards.map((w) => (
          <Row key={w.id} icon={<BoardIcon color={t.accent} size={20} />} title={w.name} subtitle={w.circleName}
            onPress={() => void act((s, tok) => s.api.moveTaskToBoard(tok, circleId, taskId, { circleId: w.circleId, workboardId: w.id })).then((ok) => { if (ok) onMoved(); })} />
        )) : <Button label="Choose a board" kind="secondary" onPress={() => setOpen(true)} />}
    </>
  );
}
