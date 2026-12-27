/** Change how a hosted agent works and what it may cost. */
import { useEffect, useState } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { fromForm, toForm, type HostingForm } from '../../../agent-words';
import { HostingFields } from '../../../hosting-fields';
import { useLoad } from '../../../use-load';
import { Button, ErrorText, Screen } from '../../../ui';

export default function AgentSetup() {
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id: string }>();
  const { data, error: loadError, session } = useLoad(async (s, tok) => {
    const { agent } = await s.api.agent(tok, id);
    if (!agent.hosting) throw new Error('This agent does not run on your organization’s agent service.');
    return { name: agent.name, limits: agent.hosting.limits, settings: agent.hosting.settings };
  }, [id]);
  const [form, setForm] = useState<HostingForm | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { if (data && !form) setForm(toForm(data.settings, data.limits)); }, [data, form]);
  const title = `How ${data?.name ?? 'it'} works`;
  if (!data || !form) return <Screen title={title} onBack={() => router.back()}><ErrorText error={loadError} /></Screen>;

  const save = async () => {
    if (!session) return;
    setBusy(true);
    setError(null);
    try {
      await session.api.changeAgentHosting(await session.token(), id, fromForm(form, data.limits));
      router.back();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  return (
    <Screen title={title} onBack={() => router.back()}>
      <HostingFields form={form} limits={data.limits} onChange={(v) => setForm({ ...form, ...v })} />
      <ErrorText error={error ?? loadError} />
      <Button label="Save" onPress={() => void save()} busy={busy} />
    </Screen>
  );
}
