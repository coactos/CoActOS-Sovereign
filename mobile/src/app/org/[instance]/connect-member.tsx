/** Connect to a member over this organization, without meeting: ask someone, or answer who asked. */
import { useCallback, useState } from 'react';
import { useFocusEffect, useRouter } from 'expo-router';
import { peopleOnly, type ConnectionSession, type MemberSummary } from '@coactos/client-core';
import { connections } from '../../../connections';
import { getDevice } from '../../../device';
import { useOrg } from '../../../org-context';
import { connectionRequests } from '../../../org-connections';
import { IS_WEB } from '../../../session';
import { Actions, Body, Button, Card, CardTitle, ErrorText, Field, PersonPicker, Screen, SectionTitle } from '../../../ui';

const ABOUT = (
  <>
    <Body>You ask, and they confirm. Each of you signs that you know the other, and the organization passes the signatures on.</Body>
    <Body>Meeting in person is stronger: then you have each checked who the other one is. You can do that under Connections.</Body>
  </>
);

export default function ConnectMember() {
  const router = useRouter();
  const { session, me } = useOrg();
  const [members, setMembers] = useState<MemberSummary[] | null>(null);
  const [toAnswer, setToAnswer] = useState<ConnectionSession[]>([]);
  const [waiting, setWaiting] = useState<ConnectionSession[]>([]);
  const [asking, setAsking] = useState<MemberSummary | null>(null);
  const [search, setSearch] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!session || !me || IS_WEB) return;
    const r = await connectionRequests(session.instance);
    setToAnswer(r.toAnswer); setWaiting(r.waiting);
    const known = new Set([me.did, ...r.underway, ...(await connections.list()).filter((c) => c.verified).map((c) => c.remoteDid), ...[...r.toAnswer, ...r.waiting].map((s) => s.peer!.did)]);
    setMembers(peopleOnly((await session.api.members(await session.token())).members).filter((m) => !known.has(m.did)));
  }, [session, me]);
  useFocusEffect(useCallback(() => { load().catch((e: Error) => setError(e.message)); }, [load]));

  const run = async (key: string, fn: () => Promise<unknown>, done: string | null) => {
    setBusy(key); setError(null); setMessage(null);
    try { await fn(); await load(); setMessage(done); } catch (e) { setError((e as Error).message); } finally { setBusy(null); }
  };
  const org = session?.instance ?? '';

  if (IS_WEB) return <Screen title="Connect to a member" onBack={() => router.back()}><Body>Your phone signs your connections. Open this page in the CoActOS app.</Body></Screen>;
  return (
    <Screen title="Connect to a member" onBack={() => router.back()} about={ABOUT}>
      <ErrorText error={error} />
      {message ? <Card><Body style={{ marginBottom: 0 }}>{message}</Body></Card> : null}

      {toAnswer.length ? <SectionTitle>Waiting for you</SectionTitle> : null}
      {toAnswer.map((s) => (
        <Card key={s.id} strong>
          <CardTitle>{`${s.peer!.displayName} says you know each other`}</CardTitle>
          <Actions even>
            <Button label="Yes, connect" busy={busy === s.id} disabled={busy !== null} onPress={() => void run(s.id, async () => (await getDevice()).client.confirmConnection(org, s.id), `You confirmed. It is complete once ${s.peer!.displayName} opens the app.`)} />
            <Button label="Decline" kind="secondary" disabled={busy !== null} onPress={() => void run(s.id, async () => session!.api.declineConnection(await session!.token(), s.id), null)} />
          </Actions>
        </Card>
      ))}

      {members?.length ? (
        <>
          <SectionTitle>Who do you know here?</SectionTitle>
          {asking ? (
            <Card strong>
              <CardTitle>{`Ask ${asking.displayName}?`}</CardTitle>
              <Body style={{ marginTop: 6 }}>They are told that you say you know each other, and can confirm or decline.</Body>
              <Actions even>
                <Button label="Send the request" busy={busy === asking.did} onPress={() => void run(asking.did, async () => (await getDevice()).client.connectWith(org, asking.did), 'Your request was sent.').then(() => setAsking(null))} />
                <Button label="Cancel" kind="secondary" disabled={busy !== null} onPress={() => setAsking(null)} />
              </Actions>
            </Card>
          ) : (
            <>
              {members.length > 8 ? <Field label="Search" value={search} onChangeText={setSearch} autoCorrect={false} /> : null}
              <PersonPicker people={members.filter((m) => m.displayName.toLowerCase().includes(search.trim().toLowerCase()))} emptyText="Nobody by that name." onPick={(did) => { setMessage(null); setAsking(members.find((m) => m.did === did) ?? null); }} />
            </>
          )}
        </>
      ) : null}
      {members?.length === 0 && !toAnswer.length && !waiting.length ? <Body muted>You are connected to everyone here.</Body> : null}

      {waiting.length ? <SectionTitle>Waiting for their answer</SectionTitle> : null}
      {waiting.map((s) => <Card key={s.id}><CardTitle>{s.peer!.displayName}</CardTitle></Card>)}
    </Screen>
  );
}
