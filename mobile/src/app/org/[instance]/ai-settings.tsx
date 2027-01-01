/** Organization admins: the AI assistant's providers (tried in order) and how much it is used. */
import { useState } from 'react';
import { Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import type { AiProvider, AiProviderKind } from '@coactos/client-core';
import { useLoad } from '../../../use-load';
import { Actions, Badge, Body, Button, ConfirmButton, Card, Checkbox, ErrorText, Field, Screen, SectionTitle, Segmented, useTheme } from '../../../ui';

const KIND_WORDS: Record<AiProviderKind, string> = { anthropic: 'Anthropic (Claude)', openai: 'OpenAI', 'openai-compatible': 'Local / compatible server' };

export default function AiSettings() {
  const t = useTheme();
  const router = useRouter();
  const { data, error, act } = useLoad(async (s, tok) => ({ ...(await s.api.aiProviders(tok)), usage: await s.api.aiUsage(tok) }), []);
  const [adding, setAdding] = useState(false);
  const [tests, setTests] = useState<Record<string, string>>({});

  const providers = data?.providers ?? [];
  return (
    <Screen title="AI assistant" onBack={() => router.back()}>
      <Body muted style={{ fontSize: 14 }}>
        The assistant reviews proposals, pulls suggestions from discussions and checks decisions before they are finalized. It is optional:
        everything works without it. What it analyzes (a decision’s text and discussion, with names replaced) is sent to the provider you choose;
        a local model keeps it on your own hardware. It never sees chat.
      </Body>
      <ErrorText error={error} />
      <SectionTitle>Providers (tried in this order)</SectionTitle>
      {data && !providers.length ? <Body muted>None yet: the assistant is off.</Body> : null}
      {providers.map((p, i) => (
        <ProviderRow key={p.id} p={p} first={i === 0} last={i === providers.length - 1} test={tests[p.id]}
          act={act} onTest={() => void act(async (s, tok) => {
            setTests({ ...tests, [p.id]: 'Testing…' });
            const r = await s.api.testAiProvider(tok, p.id);
            setTests((x) => ({ ...x, [p.id]: r.ok ? `✓ Answered “${r.reply}” in ${(r.ms / 1000).toFixed(1)} s` : `⚠ ${r.error}` }));
          })} />
      ))}
      {adding ? <AddProvider defaults={data?.defaults} onDone={() => setAdding(false)} act={act} /> : <Button label="Add a provider" kind="secondary" onPress={() => setAdding(true)} />}

      {data?.usage.byMonth.length ? (
        <>
          <SectionTitle>Use</SectionTitle>
          {data.usage.byMonth.map((u) => (
            <View key={`${u.month}${u.providerKind}${u.model}`} style={{ flexDirection: 'row', paddingVertical: 3, borderBottomWidth: 0.5, borderColor: t.border }}>
              <Text style={{ color: t.fg, flex: 1, fontSize: 14 }}>{u.month} · {u.model}</Text>
              <Text style={{ color: t.fg, fontSize: 14 }}>
                {u.calls} calls{u.failed ? ` (${u.failed} failed)` : ''} · {(u.inputTokens + u.outputTokens).toLocaleString()} tokens
              </Text>
            </View>
          ))}
          <Text style={{ color: t.muted, fontSize: 14, marginTop: 6 }}>
            Last 30 days: {data.usage.last30Days.map((f) => `${f.feature.replace('decision.', '')} ${f.calls}`).join(' · ')}
          </Text>
        </>
      ) : null}
    </Screen>
  );
}

type Act = ReturnType<typeof useLoad>['act'];

function ProviderRow({ p, first, last, test, act, onTest }: { p: AiProvider; first: boolean; last: boolean; test?: string; act: Act; onTest: () => void }) {
  const t = useTheme();
  const [key, setKey] = useState<string | null>(null);
  const update = (body: Parameters<import('@coactos/client-core').InstanceClient['updateAiProvider']>[2]) => act((s, tok) => s.api.updateAiProvider(tok, p.id, body));
  return (
    <Card>
      <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap' }}>
        <Text style={{ color: t.fg, fontWeight: '600', fontSize: 16, flex: 1 }}>{p.label || KIND_WORDS[p.kind]}</Text>
        {!p.enabled ? <Badge label="Off" /> : null}
      </View>
      <Text style={{ color: t.muted, fontSize: 14 }}>
        {KIND_WORDS[p.kind]} · {p.model}{p.baseUrl ? ` · ${p.baseUrl}` : ''}{p.hasKey ? ` · key ${p.keyHint}` : ' · no key'}
      </Text>
      {test ? <Text style={{ color: test.startsWith('✓') ? t.ok : test.startsWith('⚠') ? t.danger : t.muted, fontSize: 14, marginTop: 4 }}>{test}</Text> : null}
      <Checkbox label="Use this provider" checked={p.enabled} onChange={(v) => void update({ enabled: v })} />
      <Actions>
        <Button label="Test" kind="link" onPress={onTest} />
        {!first ? <Button label="↑ Try earlier" kind="link" onPress={() => void update({ move: 'up' })} /> : null}
        {!last ? <Button label="↓ Try later" kind="link" onPress={() => void update({ move: 'down' })} /> : null}
        <Button label={p.hasKey ? 'Replace the key' : 'Add a key'} kind="link" onPress={() => setKey(key === null ? '' : null)} />
        <ConfirmButton label="Remove" question={`Remove ${p.label || KIND_WORDS[p.kind]}? Its key is deleted from the server, and the AI features stop using it.`} yes="Remove" onConfirm={() => void act((s, tok) => s.api.removeAiProvider(tok, p.id))} />
      </Actions>
      {key !== null ? (
        <>
          <Field label="API key" value={key} onChangeText={setKey} secureTextEntry autoCapitalize="none" autoCorrect={false} />
          <Button label="Save the key" disabled={!key.trim()} onPress={() => void update({ apiKey: key.trim() }).then((ok) => ok && setKey(null))} />
        </>
      ) : null}
    </Card>
  );
}

function AddProvider({ defaults, onDone, act }: { defaults?: Record<AiProviderKind, string | null>; onDone: () => void; act: Act }) {
  const [kind, setKind] = useState<AiProviderKind>('anthropic');
  const [label, setLabel] = useState('');
  const [model, setModel] = useState('');
  const [baseUrl, setBaseUrl] = useState('');
  const [apiKey, setApiKey] = useState('');
  const local = kind === 'openai-compatible';
  return (
    <Card>
      <Segmented label="Provider" value={kind} onChange={setKind} options={Object.entries(KIND_WORDS) as Array<[AiProviderKind, string]>} />
      <Field label="Name (optional)" value={label} onChangeText={setLabel} maxLength={80} placeholder={local ? 'Ollama on our server' : ''} />
      <Field label={defaults?.[kind] ? `Model (default ${defaults[kind]})` : 'Model'} value={model} onChangeText={setModel} autoCapitalize="none" autoCorrect={false}
        placeholder={local ? 'llama3.1' : kind === 'openai' ? 'e.g. gpt-4o' : ''} />
      {local ? (
        <>
          <Field label="Server address" value={baseUrl} onChangeText={setBaseUrl} autoCapitalize="none" autoCorrect={false} keyboardType="url"
            placeholder="http://localhost:11434/v1" />
          <Body muted style={{ fontSize: 14 }}>
            As seen from the instance. With Docker Compose on the same machine as Ollama, use http://host.docker.internal:11434/v1.
          </Body>
        </>
      ) : null}
      <Field label={local ? 'API key (if the server needs one)' : 'API key'} value={apiKey} onChangeText={setApiKey} secureTextEntry autoCapitalize="none" autoCorrect={false} />
      <Body muted style={{ fontSize: 14 }}>The key is stored encrypted on the instance and never shown again.</Body>
      <View style={{ flexDirection: 'row', gap: 12 }}>
        <View style={{ flex: 1 }}>
          <Button label="Add" onPress={() => void act((s, tok) => s.api.addAiProvider(tok, {
            kind, label: label.trim() || undefined, model: model.trim() || undefined, baseUrl: baseUrl.trim() || undefined, apiKey: apiKey.trim() || undefined,
          })).then((ok) => ok && onDone())} />
        </View>
        <Button label="Cancel" kind="secondary" onPress={onDone} />
      </View>
    </Card>
  );
}
