/** The organization's AI agents, who answers for each, and adding one. */
import { useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { useRouter } from 'expo-router';
import { AGENT_STATE } from '../../../agent-words';
import { SparkIcon } from '../../../icons';
import { orgParam } from '../../../session';
import { useLoad } from '../../../use-load';
import { Actions, Badge, Body, Button, Card, EmptyState, ErrorText, Row, Screen, SectionTitle, useTheme } from '../../../ui';

export default function Agents() {
  const t = useTheme();
  const router = useRouter();
  const { data, error, act, reload, session } = useLoad((s, tok) => s.api.agents(tok), []);
  const [link, setLink] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const base = session ? `/org/${orgParam(session.instance)}` : '';
  const agents = data?.agents ?? [];
  const hosting = data?.hosting ?? null;
  const full = hosting !== null && hosting.used >= hosting.slots;
  const making = hosting?.orders.some((o) => o.state === 'making') ?? false;
  useEffect(() => {
    if (!making) return;
    const timer = setInterval(() => void reload(), 10_000);
    return () => clearInterval(timer);
  }, [making, reload]);
  const row = (a: (typeof agents)[number]) => (
    <Row key={a.id} icon={<SparkIcon color={t.accent} size={20} />} title={a.name}
      subtitle={a.sponsor ? `${a.sponsor.displayName} answers for it` : a.about || undefined}
      trailing={<Badge {...AGENT_STATE[a.state]} />}
      onPress={() => router.push(`${base}/agent/${a.id}` as never)} />
  );
  const ended = agents.filter((a) => a.state === 'ended');
  return (
    <Screen title="AI agents" onBack={() => router.back()}>
      <Body muted>An AI agent has its own identity and works in the roles it is given. A person always answers for it. Agents never vote and are not counted as members.</Body>
      <ErrorText error={error} />
      {data && agents.length === ended.length && !hosting?.orders.length ? <EmptyState icon={<SparkIcon color={t.accent} size={28} />} title="No AI agents yet" /> : null}
      {agents.filter((a) => a.state !== 'ended').map(row)}
      {hosting?.orders.map((o) => (
        <Card key={o.id}>
          <Text style={{ color: t.fg, fontSize: 16, fontWeight: '600' }}>{o.name}</Text>
          <View style={{ flexDirection: 'row' }}><Badge label={o.state === 'failed' ? 'Could not be set up' : 'Being set up'} tone={o.state === 'failed' ? 'danger' : 'warm'} /></View>
          <Body muted style={{ marginTop: 6 }}>{o.state === 'failed' ? o.error : hosting.answering ? 'This takes about a minute. You are told when it is ready for your signature.' : 'The agent service is not answering now. It continues by itself when it is back.'}</Body>
          <Actions>
            {o.state === 'failed' ? <Button label="Try again" onPress={() => void act((s, tok) => s.api.retryAgentOrder(tok, o.id))} /> : null}
            <Button label={o.state === 'failed' ? 'Remove' : 'Cancel'} kind="link" onPress={() => void act((s, tok) => s.api.cancelAgentOrder(tok, o.id))} />
          </Actions>
        </Card>
      ))}
      {hosting && hosting.slots > 0 ? (
        <>
          <Button label="Get an AI agent" disabled={full} onPress={() => router.push(`${base}/agent-setup` as never)} />
          <Body muted style={{ marginTop: 8 }}>{full ? `Your organization has all ${hosting.slots} of its hosted agents. End one to make room.` : `It runs on your organization’s agent service. ${hosting.used} of ${hosting.slots} in use.`}</Body>
        </>
      ) : null}
      {data?.canAdd ? (
        link ? (
          <Card>
            <Text style={{ color: t.fg, fontSize: 16, fontWeight: '600' }}>Give this link to the program that runs your agent</Text>
            <Body muted style={{ marginTop: 6 }}>It works once, for 30 minutes. The agent then shows a code, and you are asked to sign for it on your phone.</Body>
            <Text selectable style={{ color: t.fg, fontSize: 14, marginBottom: 10 }}>{link}</Text>
            <Button label={copied ? 'Copied' : 'Copy the link'} kind="secondary" onPress={() => { void Clipboard.setStringAsync(link); setCopied(true); }} />
          </Card>
        ) : (
          <Button label={hosting?.slots ? 'Connect an agent you run yourself' : 'Add an AI agent'} kind={hosting?.slots ? 'secondary' : 'primary'} onPress={() => void act(async (s, tok) => { setLink((await s.api.createAgentLink(tok)).link); setCopied(false); })} />
        )
      ) : null}
      {data?.canAdd && !link ? <Body muted style={{ marginTop: 8 }}>You will answer for it. One person can answer for at most {data.perSponsor} agents.</Body> : null}
      {ended.length ? <SectionTitle>Ended</SectionTitle> : null}
      {ended.map(row)}
    </Screen>
  );
}
