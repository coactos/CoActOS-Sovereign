/** Finances: budgets, revenue, expenses and the bank balance for the organization or one group. */
import { useState } from 'react';
import { Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { FINANCE_PERIODS, type FinancePeriod, type TransactionKind } from '@coactos/client-core';
import { useLoad } from '../../../use-load';
import { Actions, Body, Button, Card, Checkbox, ErrorText, Field, Screen, SectionTitle, Segmented, useTheme } from '../../../ui';

const PERIOD_LABEL: Record<FinancePeriod, string> = {
  daily: 'Daily', weekly: 'Weekly', monthly: 'Monthly', quarterly: 'Quarterly', annually: 'Annually', one_time: 'One-time',
};

/** "1,234.56" or "1234.56" → minor units, or null if not a clean amount. */
function toMinor(v: string): number | null {
  const s = v.replace(/[^0-9.-]/g, '');
  if (!s) return null;
  const n = Number(s);
  if (!Number.isFinite(n)) return null;
  return Math.round(n * 100);
}

function money(minor: number | null | undefined, currency: string): string {
  if (minor === null || minor === undefined) return '—';
  return new Intl.NumberFormat(undefined, { style: 'currency', currency }).format(minor / 100);
}

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

export default function Finances() {
  const t = useTheme();
  const router = useRouter();
  const { circleId } = useLocalSearchParams<{ circleId?: string }>();
  const { data, error, act } = useLoad(async (s, tok) => {
    const [dash, tx, budgets, balances] = await Promise.all([
      s.api.finances(tok, circleId ? { circleId } : {}),
      s.api.financeTransactions(tok, circleId ? { circleId } : {}),
      s.api.financeBudgets(tok, circleId ? { circleId } : {}),
      // Balances are the organization's, so its own rule applies to them, not the Space's.
      circleId ? { balances: [] } : s.api.financeBalances(tok),
    ]);
    return { dash, tx: tx.transactions, fromPayments: tx.fromPaymentsMinor ?? 0, budgets: budgets.budgets, balances: balances.balances };
  }, [circleId]);

  const [kind, setKind] = useState<TransactionKind>('expense');
  const [amount, setAmount] = useState('');
  const [description, setDescription] = useState('');
  const [category, setCategory] = useState('');
  const [date, setDate] = useState(today());
  const [roleId, setRoleId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);

  const [bName, setBName] = useState('');
  const [bAmount, setBAmount] = useState('');
  const [bPeriod, setBPeriod] = useState<FinancePeriod>('monthly');
  const [addingBudget, setAddingBudget] = useState(false);

  const [balAmount, setBalAmount] = useState('');
  const [balDate, setBalDate] = useState(today());
  const [addingBalance, setAddingBalance] = useState(false);

  const dash = data?.dash;
  // An expense goes under a role of the same place it is recorded in.
  const spendingRoles = (dash?.roles ?? []).filter((r) => (r.circleId ?? null) === (circleId || null));

  const submitTx = () => {
    const amountMinor = toMinor(amount);
    if (amountMinor === null || amountMinor <= 0) return;
    void act(async (s, tok) => {
      const r = await s.api.createTransaction(tok, { circleId: circleId || null, roleId: kind === 'expense' ? roleId : null, kind, amountMinor, description, category, occurredOn: date });
      setNotice(r.request ? 'Not recorded yet: it is waiting for approval.' : null);
      setRoleId(null); setAmount(''); setDescription(''); setCategory(''); setAdding(false);
    });
  };

  const submitBudget = () => {
    const amountMinor = toMinor(bAmount);
    if (!bName.trim() || amountMinor === null || amountMinor <= 0) return;
    void act(async (s, tok) => s.api.createBudget(tok, { circleId: circleId || null, name: bName, amountMinor, period: bPeriod }))
      .then((ok) => { if (ok) { setBName(''); setBAmount(''); setAddingBudget(false); } });
  };

  const submitBalance = () => {
    const amountMinor = toMinor(balAmount);
    if (amountMinor === null) return;
    void act(async (s, tok) => s.api.createBalance(tok, { amountMinor, asOf: balDate }))
      .then((ok) => { if (ok) { setBalAmount(''); setAddingBalance(false); } });
  };

  return (
    <Screen title={dash?.scope ? `Finances · ${dash.scope.name}` : 'Finances'} onBack={() => router.back()}>
      <ErrorText error={error} />
      {dash ? (
        <Card>
          <Text style={{ color: t.muted, fontSize: 14, marginBottom: 4 }}>Money in the bank{dash.balanceAsOf ? ` (as of ${dash.balanceAsOf})` : ''}</Text>
          <Text style={{ color: t.fg, fontSize: 24, fontWeight: '700' }}>{money(dash.balanceMinor, dash.currency)}</Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12, marginTop: 12 }}>
            <Sum label="Revenue" value={money(dash.revenueMinor, dash.currency)} tone={t.ok} />
            <Sum label="Expenses" value={money(dash.expenseMinor, dash.currency)} tone={t.danger} />
            <Sum label="Net" value={money(dash.netMinor, dash.currency)} tone={t.fg} />
            <Sum label="Allocated" value={money(dash.allocatedMinor, dash.currency)} tone={t.muted} />
          </View>
          <Body muted style={{ fontSize: 14, marginTop: 8 }}>
            Revenue, expenses and allocations roll up from this scope and everything inside it. Allocated counts active budgets and role spending caps.
          </Body>
        </Card>
      ) : null}

      <SectionTitle>Record</SectionTitle>
      {notice ? <Body>{notice}</Body> : null}
      {dash?.you.canEnter || dash?.you.canRevenue ? (
        <Button label="Add an expense or revenue" kind="secondary" onPress={() => setAdding((v) => !v)} />
      ) : null}
      {adding ? (
        <Card>
          <Segmented label="Kind" value={kind} onChange={setKind} options={[['expense', 'Expense'], ['revenue', 'Revenue']]} />
          <Field label={`Amount (${dash?.currency ?? 'USD'})`} value={amount} onChangeText={setAmount} keyboardType="decimal-pad" autoFocus />
          <Field label="What was it" value={description} onChangeText={setDescription} placeholder="e.g. Catering for the retreat" />
          <Field label="Category (optional)" value={category} onChangeText={setCategory} />
          {kind === 'expense' && spendingRoles.length ? (
            <>
              <Body style={{ marginBottom: 4 }}>Spent under a role? (optional)</Body>
              {spendingRoles.map((r) => (
                <Checkbox key={r.roleId} label={`${r.roleName} · ${money(Math.max(0, r.remainingMinor), r.currency)} left`} checked={roleId === r.roleId} onChange={(on) => setRoleId(on ? r.roleId : null)} />
              ))}
            </>
          ) : null}
          <Field label="Date" value={date} onChangeText={setDate} placeholder="YYYY-MM-DD" />
          <Actions>
            <Button label="Save" onPress={submitTx} disabled={toMinor(amount) === null} />
            <Button label="Cancel" kind="ghost" onPress={() => setAdding(false)} />
          </Actions>
        </Card>
      ) : null}

      {dash?.you.canManage ? (
        <Button label="Add a budget" kind="secondary" onPress={() => setAddingBudget((v) => !v)} />
      ) : null}
      {addingBudget ? (
        <Card>
          <Field label="Budget name" value={bName} onChangeText={setBName} autoFocus />
          <Field label={`Amount (${dash?.currency ?? 'USD'})`} value={bAmount} onChangeText={setBAmount} keyboardType="decimal-pad" />
          <Segmented label="Per" value={bPeriod} onChange={setBPeriod} options={FINANCE_PERIODS.map((p) => [p, PERIOD_LABEL[p]])} />
          <Actions>
            <Button label="Save" onPress={submitBudget} disabled={!bName.trim() || toMinor(bAmount) === null} />
            <Button label="Cancel" kind="ghost" onPress={() => setAddingBudget(false)} />
          </Actions>
        </Card>
      ) : null}

      {!circleId && dash?.you.canEnter ? (
        <Button label="Update the bank balance" kind="secondary" onPress={() => setAddingBalance((v) => !v)} />
      ) : null}
      {addingBalance ? (
        <Card>
          <Field label={`Balance (${dash?.currency ?? 'USD'})`} value={balAmount} onChangeText={setBalAmount} keyboardType="decimal-pad" autoFocus />
          <Field label="As of" value={balDate} onChangeText={setBalDate} placeholder="YYYY-MM-DD" />
          <Actions>
            <Button label="Save" onPress={submitBalance} disabled={toMinor(balAmount) === null} />
            <Button label="Cancel" kind="ghost" onPress={() => setAddingBalance(false)} />
          </Actions>
        </Card>
      ) : null}
      {dash?.roles.length ? (
        <>
          <SectionTitle>Role spending</SectionTitle>
          {dash.roles.map((r) => (
            <View key={r.roleId} style={{ paddingVertical: 6, borderBottomWidth: 0.5, borderColor: t.border }}>
              <Text style={{ color: t.fg, fontWeight: '600' }}>{r.roleName}</Text>
              <Text style={{ color: t.muted, fontSize: 14 }}>
                {r.circleName ?? 'Organization-wide'} · {PERIOD_LABEL[r.capPeriod]} cap {money(r.capMinor, r.currency)} · spent {money(r.spentMinor, r.currency)} · left {money(r.remainingMinor, r.currency)}
              </Text>
            </View>
          ))}
        </>
      ) : null}

      {data?.budgets.length ? (
        <>
          <SectionTitle>Budgets</SectionTitle>
          {data.budgets.map((b) => (
            <View key={b.id} style={{ paddingVertical: 8, borderBottomWidth: 0.5, borderColor: t.border }}>
              <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                <Text style={{ color: t.fg, fontWeight: '600' }}>{b.name}{b.circleName ? ` · ${b.circleName}` : ''}</Text>
                <Text style={{ color: t.fg, fontWeight: '600' }}>{money(b.spentMinor, b.currency)} / {money(b.amountMinor, b.currency)}</Text>
              </View>
              <Text style={{ color: t.muted, fontSize: 14 }}>{PERIOD_LABEL[b.period]} · {money(b.remainingMinor, b.currency)} left</Text>
            </View>
          ))}
        </>
      ) : null}

      {data?.balances.length ? (
        <>
          <SectionTitle>Balance history</SectionTitle>
          {data.balances.slice(0, 10).map((b) => (
            <View key={b.id} style={{ flexDirection: 'row', paddingVertical: 4, borderBottomWidth: 0.5, borderColor: t.border }}>
              <Text style={{ color: t.fg, flex: 1 }}>{b.asOf}{b.voided ? ' · void' : ''}</Text>
              <Text style={{ color: t.fg, fontWeight: '600' }}>{money(b.amountMinor, b.currency)}</Text>
            </View>
          ))}
        </>
      ) : null}

      <SectionTitle>Activity</SectionTitle>
      {data?.fromPayments ? (
        <View style={{ flexDirection: 'row', paddingVertical: 4, borderBottomWidth: 0.5, borderColor: t.border }}>
          <Text style={{ color: t.fg, flex: 1, fontSize: 14 }}>Donations and fees from members, in total</Text>
          <Text style={{ color: t.ok, fontWeight: '600', fontSize: 14 }}>+{money(data.fromPayments, dash?.currency ?? 'USD')}</Text>
        </View>
      ) : null}
      {data?.tx.length ? (
        data.tx.slice(0, 50).map((x) => (
          <View key={x.id} style={{ flexDirection: 'row', paddingVertical: 4, borderBottomWidth: 0.5, borderColor: t.border }}>
            <Text style={{ color: t.fg, flex: 1, fontSize: 14 }}>
              {x.description || x.category || x.kind}{x.circleName ? ` · ${x.circleName}` : ''}{x.voided ? ' · void' : ''}
            </Text>
            <Text style={{ color: x.kind === 'revenue' ? t.ok : t.danger, fontWeight: '600', fontSize: 14 }}>
              {x.kind === 'revenue' ? '+' : '−'}{money(x.amountMinor, x.currency)}
            </Text>
          </View>
        ))
      ) : data?.fromPayments ? null : <Body muted>Nothing recorded yet.</Body>}
    </Screen>
  );
}

function Sum({ label, value, tone }: { label: string; value: string; tone: string }) {
  return (
    <View style={{ minWidth: 86 }}>
      <Text style={{ color: tone, fontSize: 14, fontWeight: '600' }}>{label}</Text>
      <Text style={{ color: tone, fontSize: 16, fontWeight: '700' }}>{value}</Text>
    </View>
  );
}