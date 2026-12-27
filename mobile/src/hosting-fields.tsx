/** How a hosted agent works and what it may cost, as fields: when hiring one, and when changing it. */
import { MOST_INSTRUCTIONS, type HostingLimits } from '@coactos/client-core';
import { dollars, type HostingForm } from './agent-words';
import { Body, Field, SectionTitle, Segmented } from './ui';

export function HostingFields({ form, limits, onChange: set }: { form: HostingForm; limits: HostingLimits; onChange: (patch: Partial<HostingForm>) => void }) {
  return (
    <>
      <Field label="How it should work (optional)" hint="Such as its tone, what to check, and when to ask. Its tasks come from its roles." value={form.instructions}
        onChangeText={(instructions) => set({ instructions })} maxLength={MOST_INSTRUCTIONS} multiline />
      <Segmented label="May it use the web?" value={form.web} onChange={(web) => set({ web })} options={[['none', 'No'], ['sites', 'Only some sites'], ['any', 'Yes']]} />
      {form.web === 'sites' ? <Field label="Which sites" placeholder="example.com, example.org" value={form.sites} onChangeText={(sites) => set({ sites })} autoCapitalize="none" autoCorrect={false} /> : null}
      {form.web === 'none' ? null : <Body muted>It can search and read pages. It cannot sign in or fill in forms. A page may be wrong or try to mislead it, so check what it finds.</Body>}
      <Segmented label="When does it work?" value={form.when} onChange={(when) => set({ when })} options={[['work', 'When it has a task'], ['weekdays', 'Also every weekday'], ['daily', 'Also every day'], ...(form.when === 'kept' ? [['kept', 'As set at the service'] as ['kept', string]] : [])]} />
      {form.when === 'weekdays' || form.when === 'daily' ? <Field label="At what time" placeholder="09:00" value={form.time} onChangeText={(time) => set({ time })} maxLength={5} hint={`Time zone: ${form.zone.replace(/_/g, ' ')}`} /> : null}
      <SectionTitle>What it may cost</SectionTitle>
      <Field label="Most for one run, in US dollars" value={form.run} onChangeText={(run) => set({ run })} keyboardType="decimal-pad" hint={`At most ${dollars(limits.mostRunCents)}. Research needs more than small tasks.`} />
      <Field label="Most in a month, in US dollars" value={form.month} onChangeText={(month) => set({ month })} keyboardType="decimal-pad" hint={`At most ${dollars(limits.mostMonthCents)}. When it is used up, the agent rests until next month.`} />
    </>
  );
}
