/** Get an agent from the organization's agent service, or (with ?id) change how one works and what it may cost. */
import { useEffect, useState } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { MOST_INSTRUCTIONS, type AgentHosting, type HostingLimits, type HostingSettings } from '@coactos/client-core';
import { dollars, fromForm, toForm, type HostingForm } from '../../../agent-words';
import { useOrg } from '../../../org-context';
import { useLoad } from '../../../use-load';
import { Body, Button, ErrorText, Field, Screen, SectionTitle, Segmented } from '../../../ui';

export default function AgentSetup() {
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id?: string }>();
  const { session } = useOrg();
  const { data, error: loadError } = useLoad(async (s, tok): Promise<{ name: string; limits: HostingLimits; hosting: AgentHosting | null }> => {
    if (id) {
      const { agent } = await s.api.agent(tok, id);
      if (!agent.hosting) throw new Error('This agent does not run on your organization’s agent service.');
      return { name: agent.name, limits: agent.hosting.limits, hosting: agent.hosting };
    }
    const { hosting } = await s.api.agents(tok);
    if (!hosting) throw new Error('Your organization has no agent service yet.');
    return { name: '', limits: hosting, hosting: null };
  }, [id]);
  const [name, setName] = useState('');
  const [about, setAbout] = useState('');
  const [form, setForm] = useState<HostingForm | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { if (data && !form) setForm(toForm(data.hosting?.settings ?? null, data.limits)); }, [data, form]);
  const title = id ? `How ${data?.name ?? 'it'} works` : 'Get an AI agent';
  if (!data || !form) return <Screen title={title} onBack={() => router.back()}><ErrorText error={loadError} /></Screen>;
  const set = (v: Partial<HostingForm>) => setForm({ ...form, ...v });

  const save = async () => {
    if (!session) return;
    setBusy(true);
    setError(null);
    try {
      const settings: HostingSettings = fromForm(form, data.limits);
      const tok = await session.token();
      if (id) await session.api.changeAgentHosting(tok, id, settings);
      else await session.api.orderAgent(tok, { name, about, settings });
      router.back();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  return (
    <Screen title={title} onBack={() => router.back()}>
      {id ? null : (
        <>
          <Body muted>Your organization’s agent service creates the agent and runs it. You then sign for it on your phone, because a person always answers for an agent.</Body>
          <Field label="Name" value={name} onChangeText={setName} maxLength={80} autoFocus />
          <Field label="What it does" hint="Members see this." value={about} onChangeText={setAbout} maxLength={500} multiline />
        </>
      )}
      <Field label="How it should work (optional)" hint="Such as its tone, what to check, and when to ask. Its tasks come from its roles." value={form.instructions}
        onChangeText={(instructions) => set({ instructions })} maxLength={MOST_INSTRUCTIONS} multiline />
      <Segmented label="May it use the web?" value={form.web} onChange={(web) => set({ web })} options={[['none', 'No'], ['sites', 'Only some sites'], ['any', 'Yes']]} />
      {form.web === 'sites' ? <Field label="Which sites" placeholder="example.com, example.org" value={form.sites} onChangeText={(sites) => set({ sites })} autoCapitalize="none" autoCorrect={false} /> : null}
      {form.web === 'none' ? null : <Body muted>It can search and read pages. It cannot sign in or fill in forms. A page may be wrong or try to mislead it, so check what it finds.</Body>}
      <Segmented label="When does it work?" value={form.when} onChange={(when) => set({ when })} options={[['work', 'When it has a task'], ['weekdays', 'Also every weekday'], ['daily', 'Also every day'], ...(form.when === 'kept' ? [['kept', 'As set at the service'] as ['kept', string]] : [])]} />
      {form.when === 'weekdays' || form.when === 'daily' ? <Field label="At what time" placeholder="09:00" value={form.time} onChangeText={(time) => set({ time })} maxLength={5} hint={`Time zone: ${form.zone.replace(/_/g, ' ')}`} /> : null}
      <SectionTitle>What it may cost</SectionTitle>
      <Field label="Most for one run, in US dollars" value={form.run} onChangeText={(run) => set({ run })} keyboardType="decimal-pad" hint={`At most ${dollars(data.limits.mostRunCents)}. Research needs more than small tasks.`} />
      <Field label="Most in a month, in US dollars" value={form.month} onChangeText={(month) => set({ month })} keyboardType="decimal-pad" hint={`At most ${dollars(data.limits.mostMonthCents)}. When it is used up, the agent rests until next month.`} />
      <ErrorText error={error ?? loadError} />
      <Button label={id ? 'Save' : 'Get this agent'} onPress={() => void save()} busy={busy} disabled={!id && !name.trim()} />
    </Screen>
  );
}
