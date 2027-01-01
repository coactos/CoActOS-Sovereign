/** Create a team or project (informal; it can be made formal afterwards). */
import { useState } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { WORKBOARD_TEMPLATES, type TaskPriority } from '@coactos/client-core';
import { useOrg } from '../../../org-context';
import { useLoad } from '../../../use-load';
import { orgParam } from '../../../session';
import { Body, Button, Checkbox, ErrorText, Field, Screen, SectionTitle, Segmented } from '../../../ui';
import { MemberChoices, setMemberChoices, type Picked } from '../../../member-choices';
import { DraftWithAssistant, useDraft } from '../../../ai-drafts';

type SuggestedRole = { name: string; purpose: string; responsibilities: string[]; accountabilities: string[] };

type SuggestedTask = { name: string; description: string; role: string; priority: TaskPriority };

export default function NewGroup() {
  const router = useRouter();
  const { parentId } = useLocalSearchParams<{ parentId?: string }>();
  const { session, me } = useOrg();
  const [picked, setPicked] = useState<Picked>({});
  const { data } = useLoad((s, tok) => (parentId ? s.api.circle(tok, parentId) : Promise.resolve(null)), [parentId]);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [kind, setKind] = useState<'team' | 'project'>('team');
  const [status, setStatus] = useState<'planning' | 'active'>('active');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Made, though not all that was wanted in it. */
  const [created, setCreated] = useState<string | null>(null);
  const [roles, setRoles] = useState<Array<SuggestedRole & { create: boolean }>>([]);
  const [tasks, setTasks] = useState<Array<SuggestedTask & { create: boolean }>>([]);
  useDraft('project', (o) => {
    setKind('project');
    setStatus('planning');
    if (o.name) setName(o.name);
    const parts = [o.description, o.goals?.length ? `Goals:\n${o.goals.map((g: string) => `- ${g}`).join('\n')}` : '', o.timeline ? `Timeline: ${o.timeline}` : ''];
    setDescription(parts.filter(Boolean).join('\n\n'));
    setRoles((o.suggestedRoles ?? []).map((r: SuggestedRole) => ({ ...r, create: true })));
    setTasks((o.suggestedTasks ?? []).map((x: SuggestedTask) => ({ ...x, create: true })));
  });

  const create = async () => {
    if (!session) return;
    setBusy(true);
    setError(null);
    try {
      const d = await session.api.createCircle(await session.token(), {
        name, description, kind, parentId: parentId || undefined, ...(kind === 'project' ? { status } : {}),
      });
      const unset = await setMemberChoices(session, d.circle.id, picked);
      // Roles suggested by the assistant and kept by the person.
      const made = new Map<string, string>();
      const missed: string[] = [];
      for (const r of roles.filter((x) => x.create)) {
        const role = await session.api.createRole(await session.token(), {
          circleId: d.circle.id, name: r.name, purpose: r.purpose, responsibilities: r.responsibilities, accountabilities: r.accountabilities,
        }).catch(() => null);
        if (role) made.set(r.name.toLowerCase(), role.role.id);
        else missed.push(r.name);
      }
      // Then the tasks, on a first workboard, each given to its role.
      const wanted = tasks.filter((x) => x.create);
      if (wanted.length) {
        const b = await session.api.createWorkboard(await session.token(), d.circle.id, { name: 'Tasks', columns: WORKBOARD_TEMPLATES[0].columns.map((c) => ({ ...c })) }).catch(() => null);
        for (const x of wanted) {
          const task = b && await session.api.createTask(await session.token(), d.circle.id, {
            name: x.name, description: x.description, priority: x.priority, workboardId: b.workboard.id, roleId: made.get(x.role.toLowerCase()),
          }).catch(() => null);
          if (!task) missed.push(x.name);
        }
      }
      if (missed.length || unset.length) {
        setCreated(d.circle.id);
        setError([`The ${kind} was created.`, missed.length ? `These could not be added: ${missed.join(', ')}.` : '', unset.length ? `What members can do could not be set for: ${unset.join(', ')}. You can set it under Rules.` : ''].filter(Boolean).join(' '));
        setBusy(false);
        return;
      }
      router.replace(`/org/${orgParam(session.instance)}/group/${d.circle.id}` as never);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  return (
    <Screen title={data ? `New group in ${data.circle.name}` : 'New team or project'} onBack={() => router.back()}>
      <DraftWithAssistant kind="project" context={{ circleId: parentId, name, description }} />
      <Segmented label="Kind" value={kind} onChange={setKind} options={[['team', 'Team'], ['project', 'Project']]} />
      <Field label="Name" value={name} onChangeText={setName} maxLength={120} autoFocus />
      <Field label="What is it for?" value={description} onChangeText={setDescription} multiline maxLength={4000} />
      {kind === 'project' ? (
        <Segmented label="Status" value={status} onChange={setStatus} options={[['planning', 'Planning'], ['active', 'Active']]} />
      ) : null}
      <Body muted>
        New groups start informal: quick to set up, with members drawn from the organization. An organization admin can
        make it formal later, which gives it its own verifiable membership.
      </Body>
      {roles.length ? (
        <>
          <SectionTitle>Roles the assistant suggests</SectionTitle>
          {roles.map((r, i) => (
            <Checkbox key={i} label={`${r.name}${r.purpose ? ` — ${r.purpose}` : ''}`} checked={r.create}
              onChange={(v) => setRoles(roles.map((x, j) => (j === i ? { ...x, create: v } : x)))} />
          ))}
          <Body muted style={{ fontSize: 14 }}>Ticked roles are created in the project; you can edit them or offer them to people afterwards.</Body>
        </>
      ) : null}
      {tasks.length ? (
        <>
          <SectionTitle>Tasks the assistant suggests</SectionTitle>
          {tasks.map((x, i) => (
            <Checkbox key={i} label={`${x.name}${x.role ? ` (${x.role})` : ''}`} checked={x.create}
              onChange={(v) => setTasks(tasks.map((y, j) => (j === i ? { ...y, create: v } : y)))} />
          ))}
          <Body muted style={{ fontSize: 14 }}>Ticked tasks go on the project’s workboard, given to the role in brackets. You can change them afterwards.</Body>
        </>
      ) : null}
      {session && !created ? <MemberChoices session={session} parentId={parentId ?? null} aboveName={data?.circle.name ?? me?.org.name ?? 'the organization'} picked={picked} onPick={setPicked} /> : null}
      <ErrorText error={error} />
      {created ? <Button label={`Open the ${kind}`} onPress={() => router.replace(`/org/${orgParam(session!.instance)}/group/${created}` as never)} />
        : <Button label="Create" onPress={create} busy={busy} disabled={!name.trim()} />}
    </Screen>
  );
}
