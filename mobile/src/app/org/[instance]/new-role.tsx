/** Define a role for a group (or, without a group, for the whole organization). */
import { useState } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useLoad } from '../../../use-load';
import { circleNoun } from '../../../role-list';
import { RoleFields, draftOf, draftProblem, roleBody } from '../../../role-form';
import { orgParam } from '../../../session';
import { Body, Button, ErrorText, Screen } from '../../../ui';
import { DraftWithAssistant, useDraft } from '../../../ai-drafts';

export default function NewRole() {
  const router = useRouter();
  const { circleId } = useLocalSearchParams<{ circleId?: string }>();
  // Where the role will belong, so the form can say so.
  const { data: here, error: loadError, session } = useLoad((s, tok) => (circleId ? s.api.circle(tok, circleId) : Promise.resolve(null)), [circleId]);
  const [draft, setDraft] = useState(() => draftOf());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useDraft('role', (o) => setDraft((d) => ({
    ...d, name: o.name || d.name, purpose: o.purpose ?? '', responsibilities: (o.responsibilities ?? []).join('\n'),
    accountabilities: (o.accountabilities ?? []).join('\n'), decisionRights: o.decisionRights ?? '',
  })));

  const create = async () => {
    if (!session) return;
    const problem = draftProblem(draft);
    if (problem) { setError(problem); return; }
    setBusy(true);
    setError(null);
    try {
      const d = await session.api.createRole(await session.token(), { circleId: circleId || undefined, ...roleBody(draft) });
      router.replace(`/org/${orgParam(session.instance)}/role/${d.role.id}` as never);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  return (
    <Screen title={circleId ? `Define a role${here ? ` in ${here.circle.name}` : ''}` : 'Define an organization-wide role'} onBack={() => router.back()}>
      <ErrorText error={loadError} />
      {here ? <Body muted>This role will belong to {here.circle.name}, and is for people in this {circleNoun(here.circle)}.</Body> : null}
      <DraftWithAssistant kind="role" context={{ circleId, name: draft.name, purpose: draft.purpose }} />
      <RoleFields draft={draft} onChange={(p) => setDraft((d) => ({ ...d, ...p }))} autoFocus />
      <Body muted>After creating it you can offer the role to someone; they accept or decline it.</Body>
      <ErrorText error={error} />
      <Button label="Create role" onPress={create} busy={busy} disabled={!draft.name.trim()} />
    </Screen>
  );
}
