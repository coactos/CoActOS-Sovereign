/** For those who manage payments: which payments are on, what is collected for, and what came in. */
import { useState } from 'react';
import { Linking, View } from 'react-native';
import { useRouter } from 'expo-router';
import { PAYMENT_CURRENCIES, parseAmount, type Payment, type PaymentPeriod, type PaymentSettings as Settings } from '@coactos/client-core';
import { PaymentsIcon } from '../../../icons';
import { useOrg } from '../../../org-context';
import { PaymentRow } from '../../../payment-row';
import { dayOf, itemPrice } from '../../../payment-words';
import { orgParam } from '../../../session';
import { useLoad } from '../../../use-load';
import { Actions, Badge, Body, Button, ConfirmButton, Card, CardTitle, Checkbox, ErrorText, Field, Note, Row, Screen, SectionTitle, Segmented, useTheme } from '../../../ui';

type Act = ReturnType<typeof useLoad>['act'];

export default function PaymentSettings() {
  const t = useTheme();
  const router = useRouter();
  const { me, reload: reloadOrg } = useOrg();
  const { data, error, act: run, session } = useLoad(async (s, tok) => {
    const [settings, all] = await Promise.all([s.api.paymentSettings(tok), s.api.allPayments(tok)]);
    return { settings, all };
  }, []);
  // The Lobby and the cards show payments only while they are on.
  const act: Act = async (fn) => { const ok = await run(fn); if (ok) await reloadOrg(); return ok; };
  const [older, setOlder] = useState<{ payments: Payment[]; more: boolean } | null>(null);
  const [adding, setAdding] = useState(false);
  const s = data?.settings;
  const base = session ? `/org/${orgParam(session.instance)}` : '';
  const on = Boolean(s?.stripe.enabled || s?.link.enabled);
  const payments = [...(data?.all.payments ?? []), ...(older?.payments ?? [])];
  const more = older ? older.more : data?.all.more;

  return (
    <Screen title="Payment settings" onBack={() => router.back()}>
      <ErrorText error={error} />
      {s && me ? (
        <>
          <Body muted>Everything here is off until you switch it on. CoActOS never holds money, takes no share and never sees card or bank details.</Body>

          <SectionTitle>Between members</SectionTitle>
          <Card>
            <Checkbox label="Members can pay each other" checked={s.members.enabled} onChange={(v) => void act((x, tok) => x.api.setMemberPayments(tok, v))} />
            <Body muted style={{ fontSize: 14 }}>For gifts and paying each other back, through links members add to their own profiles (Venmo, PayPal, Cash App or another service). The payment happens there. Each request is seen by its two people and those who manage payments.</Body>
          </Card>

          <SectionTitle>{`Money to ${me.org.name}`}</SectionTitle>
          <StripeCard s={s} act={act} org={me.org.name} />
          <LinkCard s={s} act={act} org={me.org.name} />

          <SectionTitle>What you collect for</SectionTitle>
          {!s.items.length ? <Body muted>Nothing yet. Add a donation or a membership fee.</Body> : null}
          {s.items.filter((i) => !i.archived).map((i) => (
            <Card key={i.id}>
              <CardTitle>{i.name}</CardTitle>
              <Body muted>{i.kind === 'fee' ? 'Membership fee' : 'Donation'}, {i.amountMinor === null ? 'any amount' : itemPrice(i)}</Body>
              <Actions>
                {i.kind === 'fee' ? <Button label="Who has paid" kind="secondary" onPress={() => router.push(`${base}/fee/${i.id}` as never)} /> : null}
                <ConfirmButton label="Stop collecting" kind="ghost" question={`Stop collecting “${i.name}”? Members no longer see it. You can collect it again later.`} yes="Stop collecting" onConfirm={() => void act((x, tok) => x.api.archivePaymentItem(tok, i.id, true))} />
              </Actions>
            </Card>
          ))}
          {s.items.filter((i) => i.archived).map((i) => (
            <Row key={i.id} icon={<PaymentsIcon color={t.muted} size={20} />} title={i.name} subtitle="No longer collected. Tap to collect it again." onPress={() => void act((x, tok) => x.api.archivePaymentItem(tok, i.id, false))} />
          ))}
          {!on && s.items.some((i) => !i.archived) ? <Note>Members see these once Stripe or your own link is on.</Note> : null}
          {adding ? <NewItem s={s} act={act} onDone={() => setAdding(false)} /> : <Button label="Add a donation or fee" kind="secondary" onPress={() => setAdding(true)} />}

          <SectionTitle>Payments</SectionTitle>
          {!payments.length ? <Body muted>None yet.</Body> : null}
          {payments.map((p) => (
            <PaymentRow key={p.id} payment={p} title={p.payee ? `${p.payer.displayName} to ${p.payee.displayName}` : `${p.payer.displayName}: ${p.itemName}`}>
              {p.provider === 'link' && p.state === 'pending' ? <Button label="It arrived" kind="secondary" onPress={() => void act((x, tok) => x.api.recordPayment(tok, { paymentId: p.id }))} /> : null}
              {p.provider === 'link' && p.state === 'pending' ? <Button label="It never came" kind="ghost" onPress={() => void act((x, tok) => x.api.dismissPayment(tok, p.id))} /> : null}
            </PaymentRow>
          ))}
          {more ? <Button label="Show older ones" kind="link" onPress={() => void run(async (x, tok) => {
            const r = await x.api.allPayments(tok, payments.at(-1)!.id);
            setOlder({ payments: [...(older?.payments ?? []), ...r.payments], more: r.more });
          })} /> : null}
        </>
      ) : null}
    </Screen>
  );
}

const CONFIRM = (org: string) => `I confirm that ${org} may collect donations and membership fees, and takes care of any registration, tax and reporting this needs.`;

function StripeCard({ s, act, org }: { s: Settings; act: Act; org: string }) {
  const { hasKey, enabled, confirmed, test, keyHint, renewing } = s.stripe;
  const [key, setKey] = useState<string | null>(null);
  const [agree, setAgree] = useState(false);
  const [removing, setRemoving] = useState(false);
  return (
    <Card>
      <CardTitle>Stripe</CardTitle>
      <View style={{ flexDirection: 'row' }}><Badge label={!enabled ? 'Off' : test ? 'On, as a test' : 'On'} tone={!enabled ? 'muted' : test ? 'warm' : 'ok'} /></View>
      <Body muted style={{ fontSize: 14 }}>
        Members pay on Stripe’s own page, straight into {org}’s Stripe account. Refunds are made in Stripe and show here.
        {hasKey ? ` Key ${keyHint}.` : ''}{test ? ' This is a test key: no real money moves, and nothing is added to Finances.' : ''}
      </Body>
      {confirmed ? <Body muted style={{ fontSize: 14 }}>{confirmed.by} confirmed on {dayOf(confirmed.at)} that {org} may collect this money.</Body> : null}
      {hasKey && !confirmed ? <Checkbox label={CONFIRM(org)} checked={agree} onChange={setAgree} /> : null}
      <Actions>
        {hasKey ? enabled
          ? <Button label="Switch off" kind="secondary" onPress={() => void act((x, tok) => x.api.setStripe(tok, { enabled: false }))} />
          : <Button label="Switch on" disabled={!confirmed && !agree} onPress={() => void act((x, tok) => x.api.setStripe(tok, { enabled: true, confirmed: agree }))} /> : null}
        {key === null ? <Button label={hasKey ? 'Replace the key' : 'Connect Stripe'} kind={hasKey ? 'ghost' : 'primary'} onPress={() => setKey('')} /> : null}
        {hasKey && !removing ? <Button label="Disconnect" kind="ghost" onPress={() => setRemoving(true)} /> : null}
      </Actions>
      {renewing && enabled ? <Body muted style={{ fontSize: 14 }}>{renewing === 1 ? 'One membership renews' : `${renewing} memberships renew`} through Stripe. Switching off stops new payments, not these.</Body> : null}
      {removing ? (
        <>
          <Note tone="danger">{renewing ? `${renewing === 1 ? 'One membership keeps' : `${renewing} memberships keep`} renewing in Stripe until you cancel there, and CoActOS will no longer hear about it.` : 'CoActOS forgets the key. Past payments stay in the list.'}</Note>
          <Actions>
            <Button label="Disconnect Stripe" kind="danger" onPress={() => void act((x, tok) => x.api.removeStripe(tok)).then((ok) => ok && setRemoving(false))} />
            <Button label="Keep it" kind="ghost" onPress={() => setRemoving(false)} />
          </Actions>
        </>
      ) : null}
      {key !== null ? (
        <>
          <Body>In Stripe, create a restricted key with these permissions, and leave everything else at None:</Body>
          <Body muted>Checkout Sessions: Write{'\n'}Subscriptions: Write{'\n'}Invoices: Read{'\n'}Webhook Endpoints: Write</Body>
          <Button label="Open Stripe’s API keys" kind="link" onPress={() => void Linking.openURL('https://dashboard.stripe.com/apikeys')} />
          <Field label="Restricted key" hint="Starts with rk_live_, or rk_test_ to try it without real money." value={key} onChangeText={setKey} secureTextEntry autoCapitalize="none" autoCorrect={false} />
          <Body muted style={{ fontSize: 14 }}>It is stored encrypted on your organization’s server and never shown again.</Body>
          <Actions>
            <Button label="Save the key" disabled={!key.trim()} onPress={() => void act((x, tok) => x.api.setStripe(tok, { apiKey: key.trim() })).then((ok) => ok && setKey(null))} />
            <Button label="Cancel" kind="ghost" onPress={() => setKey(null)} />
          </Actions>
        </>
      ) : null}
    </Card>
  );
}

function LinkCard({ s, act, org }: { s: Settings; act: Act; org: string }) {
  const { enabled, url, confirmed } = s.link;
  const [typed, setTyped] = useState<string | null>(null);
  const [agree, setAgree] = useState(false);
  return (
    <Card>
      <CardTitle>Your own payment link</CardTitle>
      <View style={{ flexDirection: 'row' }}><Badge label={enabled ? 'On' : 'Off'} tone={enabled ? 'ok' : 'muted'} /></View>
      <Body muted style={{ fontSize: 14 }}>
        For organizations without Stripe. Members pay through your link, and you confirm here what arrived. Use an account of {org}, not a person’s own.{url ? ` Now: ${url}` : ''}
      </Body>
      {s.stripe.enabled && !enabled ? <Body muted style={{ fontSize: 14 }}>Switching this on switches Stripe off for new payments.</Body> : null}
      {url && !confirmed ? <Checkbox label={CONFIRM(org)} checked={agree} onChange={setAgree} /> : null}
      <Actions>
        {url ? enabled
          ? <Button label="Switch off" kind="secondary" onPress={() => void act((x, tok) => x.api.setPaymentLink(tok, { enabled: false }))} />
          : <Button label="Switch on" kind="secondary" disabled={!confirmed && !agree} onPress={() => void act((x, tok) => x.api.setPaymentLink(tok, { enabled: true, confirmed: agree }))} /> : null}
        {typed === null ? <Button label={url ? 'Change the link' : 'Add a link'} kind={url ? 'ghost' : 'secondary'} onPress={() => setTyped(url ?? '')} /> : null}
      </Actions>
      {typed !== null ? (
        <>
          <Field label="Payment link" value={typed} onChangeText={setTyped} placeholder="https://" autoCapitalize="none" autoCorrect={false} keyboardType="url" />
          <Actions>
            <Button label="Save the link" disabled={!typed.trim()} onPress={() => void act((x, tok) => x.api.setPaymentLink(tok, { url: typed.trim() })).then((ok) => ok && setTyped(null))} />
            <Button label="Cancel" kind="ghost" onPress={() => setTyped(null)} />
          </Actions>
        </>
      ) : null}
    </Card>
  );
}

function NewItem({ s, act, onDone }: { s: Settings; act: Act; onDone: () => void }) {
  const [kind, setKind] = useState<'donation' | 'fee'>('donation');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [typed, setTyped] = useState('');
  const [period, setPeriod] = useState<PaymentPeriod>('one_time');
  const [currency, setCurrency] = useState(s.currency);
  const amount = parseAmount(typed);
  const open = kind === 'donation' && !typed.trim();
  return (
    <Card>
      <Segmented label="Kind" value={kind} onChange={setKind} options={[['donation', 'Donation'], ['fee', 'Membership fee']]} />
      <Field label="Name" value={name} onChangeText={setName} maxLength={120} placeholder={kind === 'fee' ? 'Yearly membership' : 'Piano fund'} />
      <Field label="What it is for (optional)" value={description} onChangeText={setDescription} maxLength={1000} multiline />
      {s.currencyFixed ? null : <Segmented label="Currency" value={currency} onChange={setCurrency} options={PAYMENT_CURRENCIES.map((c) => [c, c])} />}
      <Field label={`Amount (${currency})`} hint={kind === 'donation' ? 'Leave it empty to let people choose.' : undefined} value={typed} onChangeText={setTyped} keyboardType="decimal-pad" />
      {open ? null : <Segmented label="How often" value={period} onChange={setPeriod} options={[['one_time', 'Once'], ['monthly', 'Every month'], ['annually', 'Every year']]} />}
      <Body muted style={{ fontSize: 14 }}>{kind === 'fee' ? 'An unpaid fee never limits what a member can do; you see who is behind. ' : ''}The amount cannot be changed later: stop collecting it and add a new one. Selling goods or tickets is not supported yet.</Body>
      <Actions>
        <Button label="Add" disabled={!name.trim() || (!open && !amount)} onPress={() => void act((x, tok) => x.api.createPaymentItem(tok, {
          kind, name: name.trim(), description: description.trim(), amountMinor: open ? null : amount, period: open ? 'one_time' : period, currency,
        })).then((ok) => ok && onDone())} />
        <Button label="Cancel" kind="ghost" onPress={onDone} />
      </Actions>
    </Card>
  );
}
