/** The organization's AI agents, who answers for each, and adding one. */
import { useEffect } from 'react';
import { Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { AGENT_STATE } from '../../../agent-words';
import { SparkIcon } from '../../../icons';
import { useOrg } from '../../../org-context';
import { orgParam } from '../../../session';
import { useLoad } from '../../../use-load';
import { Actions, Badge, Body, Button, Card, EmptyState, ErrorText, Row, Screen, SectionTitle, useTheme } from '../../../ui';

export default function Agents() {
  const t = useTheme();
  const router = useRouter();
  const { me } = useOrg();
  const { data, error, act, reload, session } = useLoad((s, tok) => s.api.agents(tok), []);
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
      subtitle={a.toSign ? 'Ready for your signature' : a.hire?.ceremonyId ? 'One more signature, for its role' : a.hire?.error ? 'Its role could not be offered' : a.sponsor ? (a.outside ? `${a.sponsor.displayName}’s own agent` : `${a.sponsor.displayName} answers for it`) : a.about || undefined}
      trailing={<Badge {...(a.toSign || a.hire?.ceremonyId || a.hire?.error ? { label: 'Your turn', tone: 'warm' as const } : AGENT_STATE[a.state])} />}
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
          <Text style={{ color: t.fg, fontSize: 16, fontWeight: '600' }}>{o.name}{o.role ? `, for the role ${o.role}` : ''}</Text>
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
          <Button label="Hire an AI agent" disabled={full} onPress={() => router.push(`${base}/hire` as never)} />
          <Body muted style={{ marginTop: 8 }}>{full ? `Your organization has all ${hosting.slots} of its hosted agents. End one to make room.` : `Everything is set up for you. ${hosting.used} of ${hosting.slots} in use.`}</Body>
        </>
      ) : (data?.canHire ?? data?.canAdd) && me?.isOrgAdmin ? (
        <Card>
          <Text style={{ color: t.fg, fontSize: 16, fontWeight: '600' }}>Hiring is not switched on yet</Text>
          <Body muted style={{ marginTop: 4, marginBottom: 0 }}>Once whoever runs your server switches it on, you can hire an AI agent here, such as a Virtual Assistant or a CFO, and everything is set up for you.</Body>
        </Card>
      ) : null}
      {data?.canAdd ? (
        <Button label="Bring your own agent" kind={hosting?.slots ? 'secondary' : 'primary'} onPress={() => router.push(`${base}/own-agent` as never)} />
      ) : null}
      {data?.canAdd ? <Body muted style={{ marginTop: 8 }}>An agent you run in Claude, ChatGPT or another AI tool. It works here when you start it in that tool. You will answer for it. One person can answer for at most {data.perSponsor} agents.</Body> : null}
      {ended.length ? <SectionTitle>Ended</SectionTitle> : null}
      {ended.map(row)}
    </Screen>
  );
}
