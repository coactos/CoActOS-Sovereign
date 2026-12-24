/** Paying another member through a link of theirs, or asking them for a reimbursement. */
import { useState } from 'react';
import { Linking, Text } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { formatMoney, parseAmount, payLinks, type PayLink } from '@coactos/client-core';
import { useOrg } from '../../../../org-context';
import { orgParam } from '../../../../session';
import { useLoad } from '../../../../use-load';
import { Actions, Body, Button, Card, ErrorText, Field, Note, Screen, SectionTitle, useTheme } from '../../../../ui';

export default function PayMember() {
  const t = useTheme();
  const router = useRouter();
  const { me } = useOrg();
  const did = decodeURIComponent(useLocalSearchParams<{ did: string }>().did);
  const { data, error, act, session } = useLoad(async (s, tok) => {
    const [member, pay] = await Promise.all([s.api.member(tok, did), s.api.payments(tok)]);
    return { member, pay };
  }, [did]);
  const [chosen, setChosen] = useState<PayLink | null>(null);
  const [typed, setTyped] = useState('');
  const [reason, setReason] = useState('');
  const name = data?.member.displayName ?? '';
  const links = payLinks(data?.member.profile?.details ?? []);
  const owed = (data?.pay.mine ?? []).filter((p) => p.payee?.did === did && p.payer.did === me?.did && p.state === 'requested');
  const amount = parseAmount(typed);

  return (
    <Screen title={name ? `You and ${name}` : 'Pay'} onBack={() => router.back()}>
      <ErrorText error={error} />
      {data && !data.pay.members ? <Body muted>Payments between members are switched off here.</Body> : null}
      {data?.pay.members ? (
        <>
          <SectionTitle>{`Pay ${name}`}</SectionTitle>
          {owed.map((p) => <Note key={p.id}>{name} asked for {formatMoney(p.amountMinor, p.currency)}: {p.reason}</Note>)}
          {!links.length ? <Body muted>{name} has no payment link on their profile yet. You can ask them for one in chat.</Body> : null}
          {chosen ? (
            <Card strong>
              <Text style={{ color: t.fg, fontSize: 18, fontWeight: '700' }}>You are leaving CoActOS</Text>
              <Body>This opens {chosen.host}:</Body>
              <Text selectable style={{ color: t.muted, fontSize: 14, lineHeight: 20, marginBottom: 8 }}>{chosen.url}</Text>
              <Body muted>Check there that it is really {name}. CoActOS cannot see whether you paid, or get the money back.</Body>
              <Actions>
                <Button label={`Open ${chosen.host}`} onPress={() => void Linking.openURL(chosen.url)} />
                <Button label="Cancel" kind="ghost" onPress={() => setChosen(null)} />
              </Actions>
            </Card>
          ) : <Actions>{links.map((l) => <Button key={l.url} label={`Pay with ${l.service}`} onPress={() => setChosen(l)} />)}</Actions>}
          {owed.map((p) => (
            <Button key={p.id} label={`I sent the ${formatMoney(p.amountMinor, p.currency)}`} kind="secondary" onPress={() => void act((s, tok) => s.api.answerReimbursement(tok, p.id, 'sent'))} />
          ))}
          <Body muted style={{ fontSize: 14 }}>For gifts and paying each other back. Selling has its own rules in most services and usually needs a business account.</Body>

          <SectionTitle>{`Ask ${name} for a reimbursement`}</SectionTitle>
          <Field label={`Amount (${data.pay.currency})`} value={typed} onChangeText={setTyped} keyboardType="decimal-pad" />
          <Field label="What it was for" value={reason} onChangeText={setReason} maxLength={300} placeholder="Your ticket for the spring concert" />
          <Button label={amount ? `Ask for ${formatMoney(amount, data.pay.currency)}` : 'Ask'} disabled={!amount || !reason.trim()}
            onPress={() => void act((s, tok) => s.api.requestReimbursement(tok, { payerDid: did, amountMinor: amount!, reason: reason.trim() }))
              .then((ok) => { if (ok && session) router.replace(`/org/${orgParam(session.instance)}/payments` as never); })} />
          <Body muted style={{ fontSize: 14 }}>You, {name} and those who manage payments can see it.</Body>
        </>
      ) : null}
    </Screen>
  );
}
