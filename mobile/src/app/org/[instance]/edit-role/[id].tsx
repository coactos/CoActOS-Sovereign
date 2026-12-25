/** Change a role: what it is, the skills it needs and its limits. */
import { useEffect, useState } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useLoad } from '../../../../use-load';
import { RoleFields, draftOf, draftProblem, roleBody, type RoleDraft } from '../../../../role-form';
import { Body, Button, ErrorText, Screen } from '../../../../ui';

export default function EditRole() {
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id: string }>();
  const { data, error: loadError, session } = useLoad((s, tok) => s.api.role(tok, id), [id]);
  const [draft, setDraft] = useState<RoleDraft | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Only the first load fills the form, so coming back to it does not undo what was typed.
  useEffect(() => { if (data) setDraft((d) => d ?? draftOf(data.role)); }, [data]);

  const save = async () => {
    if (!session || !draft) return;
    const problem = draftProblem(draft);
    if (problem) { setError(problem); return; }
    setBusy(true);
    setError(null);
    try {
      await session.api.updateRole(await session.token(), id, roleBody(draft));
      router.back();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  return (
    <Screen title="Edit role" onBack={() => router.back()}>
      <ErrorText error={loadError} />
      {draft ? (
        <>
          {data?.role.holders.length ? <Body muted>{data.role.holders.map((h) => h.displayName).join(' and ')} signed this role as it was. Changes apply from now on, and a change to its limits is sent to them.</Body> : null}
          <RoleFields draft={draft} onChange={(p) => setDraft((d) => d && { ...d, ...p })} />
          <ErrorText error={error} />
          <Button label="Save changes" onPress={save} busy={busy} disabled={!draft.name.trim()} />
        </>
      ) : null}
    </Screen>
  );
}
