/** Payments: what the organization collects for, and your own payments. */
import { useState } from 'react';
import { useRouter } from 'expo-router';
import type { Payment } from '@coactos/client-core';
import { PaymentsIcon } from '../../../icons';
import { useOrg } from '../../../org-context';
import { PaymentRow } from '../../../payment-row';
import { itemPrice } from '../../../payment-words';
import { orgParam } from '../../../session';
import { useLoad } from '../../../use-load';
import { Body, Button, EmptyState, ErrorText, Note, Row, Screen, SectionTitle, useTheme } from '../../../ui';

export default function Payments() {
  const t = useTheme();
  const router = useRouter();
  const { me } = useOrg();
  const { data, error, act, session } = useLoad((s, tok) => s.api.payments(tok), []);
  const [stopping, setStopping] = useState<string | null>(null);
  const base = session ? `/org/${orgParam(session.instance)}` : '';
  const org = me?.org.name ?? 'the organization';
  const you = me?.did;
  const answer = (p: Payment, a: 'sent' | 'received' | 'declined' | 'cancelled') => void act((s, tok) => s.api.answerReimbursement(tok, p.id, a));

  const between = (data?.mine ?? []).filter((p) => p.payee);
  const toOrg = (data?.mine ?? []).filter((p) => !p.payee && p.state !== 'expired');
  const nothing = data && !data.items.length && !data.mine.length;

  return (
    <Screen title="Payments" onBack={() => router.back()}>
      <ErrorText error={error} />
      {data?.test ? <Note>{org} is trying out payments. No real money moves.</Note> : null}
      {nothing ? (
        <EmptyState icon={<PaymentsIcon color={t.accent} size={30} />} title="Nothing here yet"
          hint={data.members ? 'To pay someone back or ask for money, open their card in Members.' : 'What you can pay for will show here.'} />
      ) : null}

      {data?.items.length ? (
        <>
          <SectionTitle>{`Pay ${org}`}</SectionTitle>
          {data.items.map((i) => (
            <Row key={i.id} icon={<PaymentsIcon color={t.accent} size={22} />} title={i.name}
              subtitle={`${i.kind === 'fee' ? 'Membership fee' : 'Donation'}, ${i.amountMinor === null ? 'any amount' : itemPrice(i)}`}
              onPress={() => router.push(`${base}/pay/${i.id}` as never)} />
          ))}
        </>
      ) : null}

      {between.length ? (
        <>
          <SectionTitle>Between you and other members</SectionTitle>
          <Body muted style={{ fontSize: 14 }}>These payments happen in another service. CoActOS cannot see them, so this is what each of you says.</Body>
          {between.map((p) => {
            const owe = p.payer.did === you;
            return (
              <PaymentRow key={p.id} payment={p} title={owe ? `To ${p.payee!.displayName}` : `From ${p.payer.displayName}`}>
                {owe && p.state === 'requested' ? <Button label="Pay" onPress={() => router.push(`${base}/pay-member/${encodeURIComponent(p.payee!.did)}` as never)} /> : null}
                {owe && p.state === 'requested' ? <Button label="I sent it" kind="secondary" onPress={() => answer(p, 'sent')} /> : null}
                {owe && p.state === 'requested' ? <Button label="Decline" kind="ghost" onPress={() => answer(p, 'declined')} /> : null}
                {!owe && (p.state === 'requested' || p.state === 'sent') ? <Button label="It arrived" kind="secondary" onPress={() => answer(p, 'received')} /> : null}
                {!owe && (p.state === 'requested' || p.state === 'sent') ? <Button label="Take it back" kind="ghost" onPress={() => answer(p, 'cancelled')} /> : null}
              </PaymentRow>
            );
          })}
        </>
      ) : null}

      {toOrg.length ? (
        <>
          <SectionTitle>{`What you paid ${org}`}</SectionTitle>
          <Body muted style={{ fontSize: 14 }}>Only you and those who manage payments can see this. For a refund, ask an admin.</Body>
          {toOrg.map((p) => (
            <PaymentRow key={p.id} payment={p} title={p.itemName ?? 'Payment'}>
              {p.state === 'pending' && data?.items.some((i) => i.id === p.itemId) ? <Button label="Continue" kind="secondary" onPress={() => router.push(`${base}/pay/${p.itemId}` as never)} /> : null}
              {p.provider === 'stripe' && (p.state === 'pending' || p.state === 'processing') ? <Button label="Check again" kind="ghost" onPress={() => void act((s, tok) => s.api.checkPayment(tok, p.id))} /> : null}
              {p.renewal === 'on' && p.state === 'paid' && stopping !== p.id ? <Button label="Stop renewing" kind="ghost" onPress={() => setStopping(p.id)} /> : null}
              {stopping === p.id ? <Button label="Yes, stop it" kind="secondary" onPress={() => void act((s, tok) => s.api.stopRenewal(tok, p.id)).then((ok) => ok && setStopping(null))} /> : null}
              {stopping === p.id ? <Button label="Keep it" kind="ghost" onPress={() => setStopping(null)} /> : null}
            </PaymentRow>
          ))}
        </>
      ) : null}
      {data?.canManage ? <Button label="Payment settings and who paid" kind="link" onPress={() => router.push(`${base}/payment-settings` as never)} /> : null}
    </Screen>
  );
}
