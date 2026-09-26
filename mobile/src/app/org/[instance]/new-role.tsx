/** Define a role for a group (or, without a group, for the whole organization). */
import { useState } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useOrg } from '../../../org-context';
import { orgParam } from '../../../session';
import { Body, Button, ErrorText, Field, Screen } from '../../../ui';
import { DraftWithAssistant, useDraft } from '../../../ai-drafts';

const lines = (s: string) => s.split('\n').map((x) => x.trim()).filter(Boolean);

export default function NewRole() {
  const router = useRouter();
  const { circleId } = useLocalSearchParams<{ circleId?: string }>();
  const { session } = useOrg();
  const [name, setName] = useState('');
  const [purpose, setPurpose] = useState('');
  const [responsibilities, setResponsibilities] = useState('');
  const [accountabilities, setAccountabilities] = useState('');
  const [decisionRights, setDecisionRights] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useDraft('role', (o) => {
    setName(o.name || name);
    setPurpose(o.purpose ?? '');
    setResponsibilities((o.responsibilities ?? []).join('\n'));
    setAccountabilities((o.accountabilities ?? []).join('\n'));
    setDecisionRights(o.decisionRights ?? '');
  });

  const create = async () => {
    if (!session) return;
    setBusy(true);
    setError(null);
    try {
      const d = await session.api.createRole(await session.token(), {
        circleId: circleId || undefined, name, purpose,
        responsibilities: lines(responsibilities), accountabilities: lines(accountabilities), decisionRights,
      });
      router.replace(`/org/${orgParam(session.instance)}/role/${d.role.id}` as never);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  return (
    <Screen title={circleId ? 'Define a role' : 'Define an organization-wide role'} onBack={() => router.back()}>
      <DraftWithAssistant kind="role" context={{ circleId, name, purpose }} />
      <Field label="Role name" value={name} onChangeText={setName} maxLength={120} autoFocus />
      <Field label="Purpose" value={purpose} onChangeText={setPurpose} multiline />
      <Field label="Responsibilities (one per line)" value={responsibilities} onChangeText={setResponsibilities} multiline />
      <Field label="Accountabilities (one per line)" value={accountabilities} onChangeText={setAccountabilities} multiline />
      <Field label="Decision rights" value={decisionRights} onChangeText={setDecisionRights} multiline />
      <Body muted>After creating it you can offer the role to someone; they accept or decline it.</Body>
      <ErrorText error={error} />
      <Button label="Create role" onPress={create} busy={busy} disabled={!name.trim()} />
    </Screen>
  );
}
