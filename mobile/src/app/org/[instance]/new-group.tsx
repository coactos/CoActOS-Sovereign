/** Create a team or project (informal; it can be made formal afterwards). */
import { useState } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useOrg } from '../../../org-context';
import { useLoad } from '../../../use-load';
import { orgParam } from '../../../session';
import { Body, Button, Checkbox, ErrorText, Field, Screen, SectionTitle, Segmented } from '../../../ui';
import { DraftWithAssistant, useDraft } from '../../../ai-drafts';

type SuggestedRole = { name: string; purpose: string; responsibilities: string[]; accountabilities: string[] };

export default function NewGroup() {
  const router = useRouter();
  const { parentId } = useLocalSearchParams<{ parentId?: string }>();
  const { session } = useOrg();
  const { data } = useLoad((s, tok) => (parentId ? s.api.circle(tok, parentId) : Promise.resolve(null)), [parentId]);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [kind, setKind] = useState<'team' | 'project'>('team');
  const [status, setStatus] = useState<'planning' | 'active'>('active');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [roles, setRoles] = useState<Array<SuggestedRole & { create: boolean }>>([]);
  useDraft('project', (o) => {
    setKind('project');
    setStatus('planning');
    if (o.name) setName(o.name);
    const parts = [o.description, o.goals?.length ? `Goals:\n${o.goals.map((g: string) => `- ${g}`).join('\n')}` : '', o.timeline ? `Timeline: ${o.timeline}` : ''];
    setDescription(parts.filter(Boolean).join('\n\n'));
    setRoles((o.suggestedRoles ?? []).map((r: SuggestedRole) => ({ ...r, create: true })));
  });

  const create = async () => {
    if (!session) return;
    setBusy(true);
    setError(null);
    try {
      const d = await session.api.createCircle(await session.token(), {
        name, description, kind, parentId: parentId || undefined, ...(kind === 'project' ? { status } : {}),
      });
      // Roles suggested by the assistant and kept by the person.
      for (const r of roles.filter((x) => x.create)) {
        await session.api.createRole(await session.token(), {
          circleId: d.circle.id, name: r.name, purpose: r.purpose, responsibilities: r.responsibilities, accountabilities: r.accountabilities,
        }).catch(() => {});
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
          <Body muted style={{ fontSize: 13 }}>Ticked roles are created in the project; you can edit them or offer them to people afterwards.</Body>
        </>
      ) : null}
      <ErrorText error={error} />
      <Button label="Create" onPress={create} busy={busy} disabled={!name.trim()} />
    </Screen>
  );
}
