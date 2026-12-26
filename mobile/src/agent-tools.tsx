/** The AI tools that work as an agent: which are connected, connecting one more, and the roles the agent is offered. */
import { useCallback, useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { TOOLS_PER_AGENT, type AgentConnectCode, type AgentSelf, type AgentView } from '@coactos/client-core';
import { TOOL_STEPS, type ToolKind } from './agent-words';
import { asAgent } from './own-agent';
import { IS_WEB, type OrgSession } from './session';
import { Actions, ago, Body, Button, Card, CardTitle, ErrorText, SectionTitle, Segmented, useTheme } from './ui';

type Act = (work: (s: OrgSession, tok: string) => Promise<unknown>) => Promise<boolean>;

export function AgentTools({ agent, act, reload }: { agent: AgentView; act: Act; reload: () => unknown }) {
  const [code, setCode] = useState<AgentConnectCode | null>(null);
  const before = code !== null;
  // The tool signs in somewhere else, so look now and then whether it is there.
  useEffect(() => {
    if (!before) return;
    const timer = setInterval(() => void reload(), 5_000);
    return () => clearInterval(timer);
  }, [before, reload]);
  const latest = agent.tools[0]?.id;
  useEffect(() => { setCode(null); }, [latest]);
  if (!agent.can.connect && !agent.tools.length) return null;
  const get = () => void act(async (s, tok) => { setCode(await s.api.agentConnectCode(tok, agent.id)); });
  return (
    <>
      <SectionTitle>AI tools</SectionTitle>
      {agent.tools.length ? null : <Body muted>No AI tool works as {agent.name} yet. Connect the one you use, such as Claude or ChatGPT.</Body>}
      {agent.tools.map((x) => (
        <Card key={x.id}>
          <CardTitle>{x.name}</CardTitle>
          <Body muted style={{ marginBottom: 6 }}>Signed in from {x.where}. {x.lastUsedAt ? `Last used ${ago(x.lastUsedAt).replace(/^(Just|Today|Yesterday)/, (w) => w.toLowerCase())}.` : 'Not used yet.'}</Body>
          <Button label="Disconnect" kind="link" onPress={() => void act((s, tok) => s.api.disconnectAgentTool(tok, agent.id, x.id))} />
        </Card>
      ))}
      {!agent.can.connect ? null : code ? <ConnectSteps code={code} onNew={get} onClose={() => setCode(null)} />
        : agent.tools.length < TOOLS_PER_AGENT ? <Button label={agent.tools.length ? 'Connect another AI tool' : 'Connect an AI tool'} kind={agent.tools.length ? 'secondary' : 'primary'} onPress={get} /> : null}
      {agent.can.connect ? <Body muted style={{ marginTop: 8 }}>It works here when you ask it to in your AI tool. It can do only what {agent.name}’s roles allow.</Body> : null}
    </>
  );
}

function ConnectSteps({ code, onNew, onClose }: { code: AgentConnectCode; onNew: () => void; onClose: () => void }) {
  const t = useTheme();
  const [tool, setTool] = useState<ToolKind>('claude');
  const [copied, setCopied] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 5_000); return () => clearInterval(timer); }, []);
  const over = Date.parse(code.expiresAt) <= now;
  const copy = (what: string) => { void Clipboard.setStringAsync(what); setCopied(what); };
  const step = (n: number, words: string) => <Text style={{ color: t.fg, fontSize: 16, marginTop: 12 }}>{n}. {words}</Text>;
  const value = (what: string, big = false) => (
    <View style={{ marginTop: 6 }}>
      <Text selectable style={{ color: t.fg, fontSize: big ? 24 : 15, fontWeight: big ? '700' : '600', letterSpacing: big ? 2 : 0, marginBottom: 6 }}>{what}</Text>
      <Button label={copied === what ? 'Copied' : big ? 'Copy the code' : 'Copy'} kind="secondary" onPress={() => copy(what)} />
    </View>
  );
  const s = TOOL_STEPS[tool];
  return (
    <Card>
      <Segmented label="Which AI tool?" value={tool} onChange={setTool} options={[['claude', 'Claude'], ['chatgpt', 'ChatGPT'], ['code', 'Claude Code'], ['other', 'Other']]} />
      {step(1, s.add)}
      {value(s.paste(code.address))}
      {step(2, s.signIn)}
      {over ? <><Body muted style={{ marginTop: 6 }}>This code has expired.</Body><Button label="Get a new code" onPress={onNew} /></> : value(code.code, true)}
      {over ? null : <Body muted style={{ marginTop: 8 }}>The code works once, for 10 minutes. Type it only on that page, and give it to nobody.</Body>}
      <Actions><Button label="Close" kind="link" onPress={onClose} /></Actions>
    </Card>
  );
}

/** Roles offered to an agent whose keys this phone holds: it accepts with the agent's own signature. */
export function AgentOffers({ agent, session, onAnswered }: { agent: AgentView; session: OrgSession; onAnswered: () => unknown }) {
  const [offers, setOffers] = useState<AgentSelf['roles']>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { did, keys, state } = agent;
  const known = keys?.label;
  const load = useCallback(async () => {
    if (IS_WEB || state !== 'active') return;
    const me = await (await asAgent({ did, keys }))?.me(session.instance);
    setOffers(me?.roles.filter((r) => r.status === 'offered') ?? []);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `keys` is a new object at each load; its label says whether it changed
  }, [did, known, state, session]);
  useEffect(() => { load().catch((e: Error) => setError(e.message)); }, [load]);
  const answer = async (r: AgentSelf['roles'][number], yes: boolean) => {
    setBusy(true);
    setError(null);
    try {
      const me = (await asAgent({ did, keys }))!;
      if (yes) await me.acceptRole(session.instance, r.ceremonyId!);
      else await me.declineRole(session.instance, r.assignmentId);
      await load();
      onAnswered();
    } catch (e) { setError((e as Error).message); }
    setBusy(false);
  };
  return (
    <>
      <ErrorText error={error} />
      {offers.map((r) => (
        <Card key={r.assignmentId}>
          <CardTitle>{r.offeredBy} offers {agent.name} the role {r.name}</CardTitle>
          <Body muted>{r.circleName ?? 'Organization-wide'}</Body>
          {r.purpose ? <Body>{r.purpose}</Body> : null}
          {r.responsibilities.length ? <Body>{r.responsibilities.map((x) => `• ${x}`).join('\n')}</Body> : null}
          {r.decisionRights ? <Body>It may decide: {r.decisionRights}</Body> : null}
          <Actions>
            <Button label="Accept for it" onPress={() => void answer(r, true)} busy={busy} />
            <Button label="Decline" kind="secondary" onPress={() => void answer(r, false)} disabled={busy} />
          </Actions>
        </Card>
      ))}
    </>
  );
}
