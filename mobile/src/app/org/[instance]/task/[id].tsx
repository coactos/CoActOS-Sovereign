/** Create or edit a task: description, goals, definition of done, priority, assignees, dates. */
import { useEffect, useState } from 'react';
import { View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import type { Task, TaskInput, TaskPriority } from '@coactos/client-core';
import { PRIORITIES } from '@coactos/client-core';
import { useLoad } from '../../../../use-load';
import { Body, Button, Checkbox, ErrorText, Field, Screen, SectionTitle, Segmented } from '../../../../ui';

export default function TaskScreen() {
  const router = useRouter();
  const { id, circleId, boardId, columnId } = useLocalSearchParams<{ id: string; circleId: string; boardId: string; columnId?: string }>();
  const isNew = id === 'new';

  const { data, error, act } = useLoad(async (s, tok) => {
    const detail = await s.api.circle(tok, circleId);
    const existing = isNew ? null : (await s.api.task(tok, circleId, id)).task;
    return { members: detail.members, meDid: (await s.api.me(tok)).did, existing };
  }, [id, circleId]);

  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [goals, setGoals] = useState('');
  const [definitionOfDone, setDefinitionOfDone] = useState('');
  const [priority, setPriority] = useState<TaskPriority>('medium');
  const [estimatedHours, setEstimatedHours] = useState('');
  const [dueDate, setDueDate] = useState('');
  const [tags, setTags] = useState('');
  const [assignees, setAssignees] = useState<string[]>([]);

  useEffect(() => {
    const e = data?.existing as Task | undefined;
    if (!e) return;
    setName(e.name); setDescription(e.description); setGoals(e.goals); setDefinitionOfDone(e.definitionOfDone);
    setPriority(e.priority); setEstimatedHours(e.estimatedHours?.toString() ?? '');
    setDueDate(e.dueDate?.slice(0, 10) ?? ''); setTags(e.tags.join(', ')); setAssignees(e.assignees.map((a) => a.did));
  }, [data?.existing]);

  const toggle = (did: string) => setAssignees((xs) => (xs.includes(did) ? xs.filter((x) => x !== did) : [...xs, did]));

  const build = (): TaskInput | null => {
    const trimmed = name.trim();
    if (!trimmed) return null;
    const num = (s: string) => (s.trim() ? Number(s) : null);
    const tagList = tags.split(',').map((s) => s.trim()).filter(Boolean);
    return {
      name: trimmed,
      description: description.trim(), goals: goals.trim(), definitionOfDone: definitionOfDone.trim(),
      priority, assignees, estimatedHours: num(estimatedHours), dueDate: dueDate.trim() || null, tags: tagList,
      ...(isNew ? { workboardId: boardId, columnId: columnId as string | undefined } : {}),
    };
  };

  const save = () => {
    const body = build();
    if (!body) return Promise.resolve(false);
    return act((s, tok) => (isNew ? s.api.createTask(tok, circleId, body) : s.api.updateTask(tok, circleId, id, body)))
      .then((ok) => { if (ok) router.back(); return ok; });
  };
  const archive = () => act((s, tok) => s.api.setTaskArchived(tok, circleId, id, true)).then((ok) => ok && router.back());
  const remove = () => act((s, tok) => s.api.deleteTask(tok, circleId, id)).then((ok) => ok && router.back());

  return (
    <Screen title={isNew ? 'New task' : 'Task'} onBack={() => router.back()}>
      <ErrorText error={error} />
      <Field label="Name" value={name} onChangeText={setName} placeholder="What needs doing?" />
      <Field label="Description" value={description} onChangeText={setDescription} placeholder="Details" multiline />
      <Field label="Goals" value={goals} onChangeText={setGoals} placeholder="What this task aims to achieve" multiline />
      <Field label="Definition of done" value={definitionOfDone} onChangeText={setDefinitionOfDone} placeholder="How you know it is finished" multiline />
      <Segmented label="Priority" value={priority} options={PRIORITIES.map((p) => [p, p[0].toUpperCase() + p.slice(1)] as [TaskPriority, string])} onChange={setPriority} />
      <Field label="Estimated hours" value={estimatedHours} onChangeText={setEstimatedHours} keyboardType="numeric" placeholder="2" />
      <Field label="Due date" value={dueDate} onChangeText={setDueDate} placeholder="YYYY-MM-DD" />
      <Field label="Tags (comma-separated)" value={tags} onChangeText={setTags} placeholder="docs, governance" />

      <SectionTitle>Assignees</SectionTitle>
      {data?.members.length ? (
        data.members.map((m) => (
          <Checkbox key={m.did} label={`${m.displayName}${m.did === data.meDid ? ' (you)' : ''}`} checked={assignees.includes(m.did)} onChange={() => toggle(m.did)} />
        ))
      ) : <Body muted>No members to assign.</Body>}

      <Button label={isNew ? 'Create task' : 'Save changes'} onPress={save} disabled={!name.trim()} />
      {!isNew ? (
        <>
          <Button label="Archive task" kind="link" onPress={archive} />
          <Button label="Delete task" kind="link" onPress={remove} />
        </>
      ) : null}
      <View style={{ height: 24 }} />
    </Screen>
  );
}
