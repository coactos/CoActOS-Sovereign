/** Bring one's own AI agent here: one the person has, or a new one. Then they sign for it and connect the AI tool. */
import { useCallback, useState } from 'react';
import { Text } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { useFocusEffect, useRouter } from 'expo-router';
import { SparkIcon } from '../../../icons';
import { useOrg } from '../../../org-context';
import { bringTo, keepKnown, makeOwnAgent } from '../../../own-agent';
import { ownAgentStore, type OwnAgent } from '../../../personal-space';
import { IS_WEB, orgParam } from '../../../session';
import { Body, Button, Card, ErrorText, Field, Row, Screen, SectionTitle, useTheme } from '../../../ui';

export default function OwnAgent() {
  const t = useTheme();
  const router = useRouter();
  const { session } = useOrg();
  const [name, setName] = useState('');
  const [about, setAbout] = useState('');
  const [link, setLink] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** The person's agents that are not here yet. */
  const [mine, setMine] = useState<OwnAgent[]>([]);
  useFocusEffect(useCallback(() => {
    if (IS_WEB || !session) return;
    void (async () => {
      const { agents } = await session.api.agents(await session.token());
      await keepKnown(agents);
      const here = new Set(agents.filter((a) => a.state !== 'ended').map((a) => a.did));
      setMine((await ownAgentStore.list()).filter((a) => !here.has(a.did)));
    })().catch((e: Error) => setError(e.message));
  }, [session]));

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try { await work(); } catch (e) { setError((e as Error).message); }
    setBusy(false);
  };
  const bring = (a: OwnAgent) => run(async () => {
    const id = await bringTo(session!, a);
    router.replace(`/org/${orgParam(session!.instance)}/agent/${encodeURIComponent(id)}` as never);
  });
  const make = async () => {
    let a: OwnAgent | null = null;
    await run(async () => { a = await makeOwnAgent(name.trim(), about.trim()); setMine((all) => [...all, a!]); setName(''); setAbout(''); });
    if (a) await bring(a);
  };
  const makeLink = () => run(async () => {
    setLink((await session!.api.createAgentLink(await session!.token())).link);
    setCopied(false);
  });

  return (
    <Screen title="Bring your own agent" onBack={() => router.back()}>
      <Body>Let an agent you run with your own AI tool, such as Claude or ChatGPT, work here. It has one identity that you can bring into every organization of yours, and you answer for it. It works when you start it in that tool.</Body>
      {IS_WEB ? <Body muted>Do this in the CoActOS app on your phone, because the agent’s identity is made and kept there. You can connect the AI tool from this browser afterwards.</Body> : (
        <>
          {mine.length ? <SectionTitle>Your agents</SectionTitle> : null}
          {mine.map((a) => <Row key={a.did} icon={<SparkIcon color={t.accent} size={20} />} title={`Bring ${a.name} here`} subtitle={a.about || undefined} onPress={busy ? undefined : () => void bring(a)} />)}
          {mine.length ? <SectionTitle>A new agent</SectionTitle> : null}
          <Field label="Name" value={name} onChangeText={setName} maxLength={80} />
          <Field label="What it does" hint="Members see this." value={about} onChangeText={setAbout} maxLength={500} multiline />
          <Button label="Create this agent" onPress={() => void make()} busy={busy && !link} disabled={busy || !session || !name.trim()} />
          <Body muted style={{ marginTop: 8 }}>Next, you sign for it and connect your AI tool. You find it in your Personal Space too.</Body>
        </>
      )}
      <ErrorText error={error} />

      <SectionTitle>For developers</SectionTitle>
      {link ? (
        <Card>
          <Text style={{ color: t.fg, fontSize: 16, fontWeight: '600' }}>Give this link to the program that runs your agent</Text>
          <Body muted style={{ marginTop: 6 }}>It works once, for 30 minutes. The agent then shows a code, and you are asked to sign for it on your phone.</Body>
          <Text selectable style={{ color: t.fg, fontSize: 14, marginBottom: 10 }}>{link}</Text>
          <Button label={copied ? 'Copied' : 'Copy the link'} kind="secondary" onPress={() => { void Clipboard.setStringAsync(link); setCopied(true); }} />
        </Card>
      ) : (
        <>
          <Body muted>If you wrote a program that runs an agent and keeps its identity, it joins with a link.</Body>
          <Button label="Make a link" kind="secondary" onPress={() => void makeLink()} disabled={busy || !session} />
        </>
      )}
    </Screen>
  );
}
