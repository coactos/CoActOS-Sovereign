/** What an AI agent did, asked approval for or was refused. For its sponsor and organization admins. */
import { useState } from 'react';
import { useRouter } from 'expo-router';
import type { AgentAction } from '@coactos/client-core';
import { actionWords } from './agent-words';
import { orgParam } from './session';
import { useLoad } from './use-load';
import { ago, Body, Button, ErrorText, Row, SectionTitle } from './ui';

const PAGE = 50;

export function AgentActivity({ id }: { id: string }) {
  const router = useRouter();
  const [older, setOlder] = useState<AgentAction[]>([]);
  const [done, setDone] = useState(false);
  const { data, error, session } = useLoad(async (s, tok) => { setOlder([]); setDone(false); return s.api.agentActivity(tok, id); }, [id]);
  if (!data) return <ErrorText error={error} />;
  const all = [...data.actions, ...older];
  const more = async () => {
    if (!session) return;
    const { actions } = await session.api.agentActivity(await session.token(), id, all.at(-1)!.id);
    setOlder([...older, ...actions]);
    setDone(actions.length < PAGE);
  };
  return (
    <>
      <SectionTitle>What it did</SectionTitle>
      <ErrorText error={error} />
      {all.length ? null : <Body muted>Nothing yet. What it reads is not listed.</Body>}
      {all.map((a) => (
        <Row key={a.id} title={actionWords(a)}
          subtitle={[a.about || (a.role ? '' : 'In a group you are not in'), a.role ? `as ${a.role}` : '', ago(a.at)].filter(Boolean).join(' · ')}
          onPress={a.link && session ? () => router.push(`/org/${orgParam(session.instance)}/${a.link}` as never) : undefined} />
      ))}
      {!done && all.length >= PAGE ? <Button label="Older" kind="link" onPress={() => void more()} /> : null}
    </>
  );
}
