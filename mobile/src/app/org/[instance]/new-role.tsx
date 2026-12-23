/** Define a role for a group (or, without a group, for the whole organization). */
import { useState } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useLoad } from '../../../use-load';
import { circleNoun } from '../../../role-list';
import { orgParam } from '../../../session';
import { Body, Button, Checkbox, ErrorText, Field, Screen, Segmented } from '../../../ui';
import { FINANCE_PERIODS, type FinancePeriod } from '@coactos/client-core';
import { DraftWithAssistant, useDraft } from '../../../ai-drafts';

const lines = (s: string) => s.split('\n').map((x) => x.trim()).filter(Boolean);
const PERIOD_LABEL: Record<FinancePeriod, string> = { daily: 'Daily', weekly: 'Weekly', monthly: 'Monthly', quarterly: 'Quarterly', annually: 'Annually', one_time: 'One-time' };
const toMinor = (s: string) => { const n = Number((s || '').replace(/[^0-9.-]/g, '')); return Number.isFinite(n) ? Math.round(n * 100) : 0; };

export default function NewRole() {
  const router = useRouter();
  const { circleId } = useLocalSearchParams<{ circleId?: string }>();
  // Where the role will belong, so the form can say so.
  const { data: here, error: loadError, session } = useLoad((s, tok) => (circleId ? s.api.circle(tok, circleId) : Promise.resolve(null)), [circleId]);
  const [name, setName] = useState('');
  const [purpose, setPurpose] = useState('');
  const [responsibilities, setResponsibilities] = useState('');
  const [accountabilities, setAccountabilities] = useState('');
  const [decisionRights, setDecisionRights] = useState('');
  const [spendingAuthority, setSpendingAuthority] = useState(false);
  const [spendingCap, setSpendingCap] = useState('');
  const [spendingCapPeriod, setSpendingCapPeriod] = useState<FinancePeriod>('monthly');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useDraft('role', (o) => {
    setName(o.name || name);
    setPurpose(o.purpose ?? '');
    setResponsibilities((o.responsibilities ?? []).join('\n'));
    setAccountabilities((o.accountabilities ?? []).join('\n'));
    setDecisionRights(o.decisionRights ?? '');
  });

  const create = async () => {
    if (!session) return;
    setBusy(true);
    setError(null);
    try {
      const d = await session.api.createRole(await session.token(), {
        circleId: circleId || undefined, name, purpose,
        responsibilities: lines(responsibilities), accountabilities: lines(accountabilities), decisionRights,
        spendingAuthority,
        spendingCapMinor: spendingAuthority ? toMinor(spendingCap) : null,
        spendingCapPeriod,
      });
      router.replace(`/org/${orgParam(session.instance)}/role/${d.role.id}` as never);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  return (
    <Screen title={circleId ? `Define a role${here ? ` in ${here.circle.name}` : ''}` : 'Define an organization-wide role'} onBack={() => router.back()}>
      <ErrorText error={loadError} />
      {here ? <Body muted>This role will belong to {here.circle.name}, and is for people in this {circleNoun(here.circle)}.</Body> : null}
      <DraftWithAssistant kind="role" context={{ circleId, name, purpose }} />
      <Field label="Role name" value={name} onChangeText={setName} maxLength={120} autoFocus />
      <Field label="Purpose" value={purpose} onChangeText={setPurpose} multiline />
      <Field label="Responsibilities (one per line)" value={responsibilities} onChangeText={setResponsibilities} multiline />
      <Field label="Accountabilities (one per line)" value={accountabilities} onChangeText={setAccountabilities} multiline />
      <Field label="Decision rights" value={decisionRights} onChangeText={setDecisionRights} multiline />
      <Checkbox label="This role has spending authority" checked={spendingAuthority} onChange={setSpendingAuthority} />
      {spendingAuthority ? (
        <>
          <Field label="Spending cap (per period)" value={spendingCap} onChangeText={setSpendingCap} keyboardType="decimal-pad" />
          <Segmented label="Per" value={spendingCapPeriod} onChange={setSpendingCapPeriod}
            options={FINANCE_PERIODS.map((p) => [p, PERIOD_LABEL[p]])} />
        </>
      ) : null}
      <Body muted>After creating it you can offer the role to someone; they accept or decline it.</Body>
      <ErrorText error={error} />
      <Button label="Create role" onPress={create} busy={busy} disabled={!name.trim()} />
    </Screen>
  );
}
