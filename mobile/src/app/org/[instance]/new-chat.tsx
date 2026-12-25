/** Start a direct message (one person) or a small group (several). */
import { peopleOnly } from '@coactos/client-core';
import { useState } from 'react';
import { View } from 'react-native';
import { useRouter } from 'expo-router';
import { useOrg } from '../../../org-context';
import { useLoad } from '../../../use-load';
import { orgParam } from '../../../session';
import { Body, Button, Checkbox, ErrorText, Field, Screen } from '../../../ui';

export default function NewChat() {
  const router = useRouter();
  const { session, me } = useOrg();
  const { data } = useLoad((s, tok) => s.api.members(tok), []);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [title, setTitle] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const people = peopleOnly(data?.members ?? []).filter((p) => p.did !== me?.did);

  const start = async () => {
    if (!session) return;
    setBusy(true);
    setError(null);
    try {
      const dids = [...picked];
      const { id } = await session.api.startConversation(await session.token(),
        dids.length === 1 ? { kind: 'direct', did: dids[0] } : { kind: 'adhoc', title, dids });
      router.replace(`/org/${orgParam(session.instance)}/chat/${id}` as never);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  return (
    <Screen title="New conversation" onBack={() => router.back()}>
      {people.length ? people.map((p) => (
        <Checkbox key={p.did} label={p.displayName} checked={picked.has(p.did)}
          onChange={(on) => { const n = new Set(picked); if (on) n.add(p.did); else n.delete(p.did); setPicked(n); }} />
      )) : <Body muted>Nobody else is in the organization yet.</Body>}
      {picked.size > 1 ? <Field label="Name (optional)" value={title} onChangeText={setTitle} maxLength={120} /> : null}
      <ErrorText error={error} />
      <View style={{ marginBottom: 24 }}>
        <Button label={picked.size > 1 ? 'Start group conversation' : 'Start conversation'} onPress={start} busy={busy} disabled={!picked.size} />
      </View>
    </Screen>
  );
}
