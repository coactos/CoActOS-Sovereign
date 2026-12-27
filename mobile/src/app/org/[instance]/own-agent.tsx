/** Bring one's own AI agent: name it, let the phone make its identity, then sign for it and connect the AI tool. */
import { useState } from 'react';
import { Text } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { useRouter } from 'expo-router';
import { useOrg } from '../../../org-context';
import { makeOwnAgent } from '../../../own-agent';
import { IS_WEB, orgParam } from '../../../session';
import { Body, Button, Card, ErrorText, Field, Screen, SectionTitle, useTheme } from '../../../ui';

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

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try { await work(); } catch (e) { setError((e as Error).message); }
    setBusy(false);
  };
  const make = () => run(async () => {
    const id = await makeOwnAgent(session!, name.trim(), about.trim());
    router.replace(`/org/${orgParam(session!.instance)}/agent/${encodeURIComponent(id)}` as never);
  });
  const makeLink = () => run(async () => {
    setLink((await session!.api.createAgentLink(await session!.token())).link);
    setCopied(false);
  });

  return (
    <Screen title="Connect an AI tool you use" onBack={() => router.back()}>
      <Body>Let the AI tool you already use, such as Claude or ChatGPT, work here as an agent. It gets an identity of its own, and you answer for it. It works only while you use that tool: ask it there to do its tasks in CoActOS.</Body>
      {IS_WEB ? <Body muted>Do this in the CoActOS app on your phone, because the agent’s identity is made and kept there. You can connect the AI tool from this browser afterwards.</Body> : (
        <>
          <Field label="Name" value={name} onChangeText={setName} maxLength={80} autoFocus />
          <Field label="What it does" hint="Members see this." value={about} onChangeText={setAbout} maxLength={500} multiline />
          <Button label="Create this agent" onPress={() => void make()} busy={busy && !link} disabled={busy || !session || !name.trim()} />
          <Body muted style={{ marginTop: 8 }}>Next, you sign for it and connect your AI tool.</Body>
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
