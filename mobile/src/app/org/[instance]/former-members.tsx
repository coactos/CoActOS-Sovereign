/** For admins: those who left or were removed, and deleting what is still here of someone who asks for it. */
import { useState } from 'react';
import { useRouter } from 'expo-router';
import type { FormerMember } from '@coactos/client-core';
import { useOrg } from '../../../org-context';
import { refreshPeople } from '../../../people';
import { useLoad } from '../../../use-load';
import { agoWithin, Body, Button, Card, CardTitle, ErrorText, Note, Screen } from '../../../ui';

export default function FormerMembers() {
  const router = useRouter();
  const { me, reload } = useOrg();
  const { data, error, act, session } = useLoad((s, tok) => s.api.formerMembers(tok), []);
  const [chosen, setChosen] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const erase = async (p: FormerMember) => {
    setBusy(true);
    await act((s, tok) => s.api.eraseFormerMember(tok, p.did));
    setBusy(false); setChosen(null);
    if (session) void refreshPeople(session);
    void reload();
  };
  return (
    <Screen title="People who left" onBack={() => router.back()}>
      <ErrorText error={error} />
      <Body muted>{`They can no longer open ${me?.org.name ?? 'the organization'}. Their name stays on what they did. If one of them asks for their data to be deleted and no longer has the app, you can do it here.`}</Body>
      {data && !data.former.length ? <Body muted>There is nobody on this list.</Body> : null}
      {data?.former.map((p) => (
        <Card key={p.did}>
          <CardTitle>{p.displayName}</CardTitle>
          <Note>{p.removedBy ? `Removed by ${p.removedBy}, ${agoWithin(p.leftAt)}` : `Left ${agoWithin(p.leftAt)}`}</Note>
          {chosen === p.did ? (
            <>
              <Body style={{ marginTop: 10 }}>{`Their name, everything they wrote in chats, their own documents and the recognition they received are deleted. This cannot be undone.`}</Body>
              <Body>Tasks, decisions and shared documents stay, under “Deleted member”. What they signed keeps their signature.</Body>
              <Body>Make sure that the request really comes from them. The other admins are told that you did this.</Body>
              <Button label={`Delete ${p.displayName}’s data`} kind="danger" busy={busy} onPress={() => void erase(p)} />
              <Button label="Cancel" kind="secondary" disabled={busy} onPress={() => setChosen(null)} />
            </>
          ) : <Button label="Delete their data" kind="link" disabled={busy} onPress={() => setChosen(p.did)} />}
        </Card>
      ))}
    </Screen>
  );
}
