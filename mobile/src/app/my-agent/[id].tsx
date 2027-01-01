/** One of the person's own AI agents: what it is called, and the organizations it works in. `new` makes one. */
import { useCallback, useState } from 'react';
import { Text, View } from 'react-native';
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { useBack } from '../../go-back';
import { agentCode } from '@coactos/vta-core';
import { AGENT_STATE } from '../../agent-words';
import { bringTo, lookAround, makeOwnAgent, type OrgAgents } from '../../own-agent';
import { ownAgentStore, type OwnAgent } from '../../personal-space';
import { IS_WEB, knownOrgs, openOrg, orgParam } from '../../session';
import { Actions, Badge, Body, Button, Card, CardTitle, ErrorText, Field, Screen, SectionTitle, useTheme } from '../../ui';

export default function MyAgent() {
  const t = useTheme();
  const router = useRouter();
  const back = useBack('/personal');
  const { id } = useLocalSearchParams<{ id: string }>();
  const isNew = id === 'new';
  const [agent, setAgent] = useState<OwnAgent | null>(null);
  const [orgs, setOrgs] = useState<OrgAgents[] | null>(null);
  const [name, setName] = useState('');
  const [about, setAbout] = useState('');
  const [editing, setEditing] = useState(false);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (IS_WEB || isNew) return;
    const show = (all: OwnAgent[]) => {
      const a = all.find((x) => x.did === id);
      if (!a) throw new Error('This agent is not on this phone.');
      setAgent(a);
    };
    show(await ownAgentStore.list());
    const r = await lookAround((await knownOrgs()).map((o) => ({ url: o.url, orgName: o.orgName })));
    show(r.mine);
    setOrgs(r.orgs);
  }, [id, isNew]);
  useFocusEffect(useCallback(() => { load().catch((e: Error) => setError(e.message)); }, [load]));

  const run = async (what: string, work: () => Promise<void>) => {
    setBusy(what);
    setError(null);
    try { await work(); } catch (e) { setError((e as Error).message); }
    setBusy(null);
  };
  const page = (url: string, there: string) => `/org/${orgParam(url)}/agent/${encodeURIComponent(there)}`;
  const make = () => run('make', async () => { router.replace(`/my-agent/${encodeURIComponent((await makeOwnAgent(name.trim(), about.trim())).did)}` as never); });
  const bring = (o: OrgAgents) => run(o.url, async () => { router.push(page(o.url, await bringTo(await openOrg(o.url), agent!)) as never); });
  const save = () => run('save', async () => { setAgent(await ownAgentStore.save({ ...agent!, name, about })); setEditing(false); });

  const fields = (
    <>
      <Field label="Name" value={name} onChangeText={setName} maxLength={80} autoFocus />
      <Field label="What it does" hint="Members of its organizations see this." value={about} onChangeText={setAbout} maxLength={500} multiline />
    </>
  );
  if (IS_WEB) return <Screen title="My AI agent" onBack={back}><Body>Your own AI agents are on your phone. Open them in the CoActOS app.</Body></Screen>;
  if (isNew) {
    return (
      <Screen title="Add your AI agent" onBack={back}>
        <Body>Your agent gets an identity of its own, made from yours and kept on this phone. You then choose which organizations it works in.</Body>
        {fields}
        <Button label="Create its identity" onPress={() => void make()} busy={busy === 'make'} disabled={!name.trim()} />
        <ErrorText error={error} />
      </Screen>
    );
  }
  if (!agent) return <Screen title="My AI agent" onBack={back}><ErrorText error={error} /></Screen>;
  const placeOf = (o: OrgAgents) => o.agents.find((x) => x.did === agent.did);
  const nowhere = orgs !== null && orgs.every((o) => !o.error && !placeOf(o));
  return (
    <Screen title={agent.name} onBack={back}>
      <View style={{ flexDirection: 'row', marginBottom: 12 }}><Badge label="Your own AI agent" tone="accent" /></View>
      {editing ? (
        <Card>
          {fields}
          <Body muted>Organizations it already works in keep the name they know.</Body>
          <Actions>
            <Button label="Save" onPress={() => void save()} busy={busy === 'save'} disabled={!name.trim()} />
            <Button label="Cancel" kind="secondary" onPress={() => setEditing(false)} />
          </Actions>
        </Card>
      ) : (
        <>
          {agent.about ? <Body>{agent.about}</Body> : null}
          <Body muted>Its code is {agentCode(agent.did)}, the same everywhere.</Body>
          <Button label="Change its name" kind="link" onPress={() => { setName(agent.name); setAbout(agent.about); setEditing(true); }} />
        </>
      )}
      <ErrorText error={error} />

      <SectionTitle>Where it works</SectionTitle>
      <Body muted>In each organization you sign for it, connect your AI tool, and it is given a role. Its work, its roles and what it may see stay apart. It works when you start it in your AI tool, and what that tool remembers is up to the tool.</Body>
      {orgs === null && !error ? <Body muted>Asking your organizations…</Body> : null}
      {orgs?.length === 0 ? <Body muted>You belong to no organization yet.</Body> : null}
      {orgs?.map((o) => {
        const there = placeOf(o);
        return (
          <Card key={o.url}>
            <CardTitle>{o.orgName}</CardTitle>
            {there ? (
              <>
                <View style={{ flexDirection: 'row', marginVertical: 6 }}><Badge {...(there.toSign ? { label: 'Waiting for your signature', tone: 'warm' as const } : AGENT_STATE[there.state])} /></View>
                {there.state === 'active' ? <Text style={{ color: t.muted, fontSize: 15 }}>{there.roles.length ? `Role: ${there.roles.join(', ')}` : 'It holds no role there yet, so it can do nothing.'}</Text> : null}
                <Button label={there.toSign ? 'Sign for it' : 'Open'} kind={there.toSign ? 'primary' : 'secondary'} onPress={() => router.push(page(o.url, there.id) as never)} />
              </>
            ) : o.error ? <Body muted>It could not be reached. {o.error}</Body>
              : o.canAdd ? <Button label={`Bring ${agent.name} here`} onPress={() => void bring(o)} busy={busy === o.url} disabled={busy !== null} />
                : <Body muted style={{ marginBottom: 0 }}>Its rules do not let you bring your own AI agent. An organization admin can change that under Rules.</Body>}
          </Card>
        );
      })}

      {!nowhere ? null : asking ? (
        <Card>
          <Body>Remove {agent.name}? It works in no organization, so its identity cannot be brought back after this.</Body>
          <Actions>
            <Button label="Remove it" kind="danger" onPress={() => void run('remove', async () => { await ownAgentStore.remove(agent.did); router.back(); })} busy={busy === 'remove'} />
            <Button label="Cancel" kind="secondary" onPress={() => setAsking(false)} />
          </Actions>
        </Card>
      ) : <Button label="Remove this agent" kind="link" onPress={() => setAsking(true)} />}
    </Screen>
  );
}
