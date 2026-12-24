/** Paying the organization: what it is for, how much, then the payment page of its own provider. */
import { useEffect, useState } from 'react';
import { Linking, Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { formatMoney, parseAmount } from '@coactos/client-core';
import { useOrg } from '../../../../org-context';
import { itemPrice, paymentStatus } from '../../../../payment-words';
import { useLoad } from '../../../../use-load';
import { Actions, Badge, Body, Button, Card, ErrorText, Field, Note, Screen, useTheme } from '../../../../ui';

export default function Pay() {
  const t = useTheme();
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id: string }>();
  const { me } = useOrg();
  const { data, error, act, reload } = useLoad((s, tok) => s.api.payments(tok), []);
  const [typed, setTyped] = useState('');
  const [opened, setOpened] = useState<{ paymentId: string; url: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const item = data?.items.find((i) => i.id === id);
  const org = me?.org.name ?? 'the organization';
  const amount = item ? item.amountMinor ?? parseAmount(typed) : null;
  const stripe = data?.org === 'stripe';
  const mine = opened ? data?.mine.find((p) => p.id === opened.paymentId) : undefined;
  const waiting = Boolean(opened && stripe && (!mine || mine.state === 'pending' || mine.state === 'processing'));

  // The person is on the payment page now; look for its result while this screen stays open.
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => void reload(), 4000);
    return () => clearInterval(timer);
  }, [waiting, reload]);

  const start = async () => {
    setBusy(true);
    await act(async (s, tok) => {
      const r = await s.api.startPayment(tok, { itemId: id, ...(item?.amountMinor === null ? { amountMinor: amount! } : {}) });
      setOpened({ paymentId: r.payment.id, url: r.url });
      // iPhones and some browsers refuse to open a page this late after the press; the button below then does it.
      await Linking.openURL(r.url).catch(() => {});
    });
    setBusy(false);
  };

  return (
    <Screen title={item?.name ?? 'Pay'} onBack={() => router.back()}>
      <ErrorText error={error} />
      {data && !item ? <Body muted>This is no longer collected.</Body> : null}
      {item && !opened ? (
        <>
          <Card>
            <Text style={{ color: t.muted, fontSize: 15 }}>{item.kind === 'fee' ? 'Membership fee' : 'Donation'} to {org}</Text>
            <Text style={{ color: t.fg, fontSize: 26, lineHeight: 34, fontWeight: '700' }}>{itemPrice(item)}</Text>
            {item.description ? <Body>{item.description}</Body> : null}
          </Card>
          {item.amountMinor === null ? <Field label={`Amount (${item.currency})`} value={typed} onChangeText={setTyped} keyboardType="decimal-pad" autoFocus /> : null}
          {data!.test ? <Note>This is a test. No real money moves.</Note> : null}
          <Body muted>
            {stripe ? `You pay on Stripe’s own page, to ${org}’s account. CoActOS never sees your card.` : `You pay through ${org}’s own link. An admin confirms it here when it arrives.`}
            {item.period !== 'one_time' ? ' It repeats until you stop it, which you can do here at any time.' : ''}
          </Body>
          <Button label={amount ? `Continue to pay ${formatMoney(amount, item.currency)}` : 'Continue'} disabled={!amount} busy={busy} onPress={() => void start()} />
        </>
      ) : null}
      {opened && item ? (
        <Card>
          {mine ? <View style={{ flexDirection: 'row', marginBottom: 6 }}><Badge label={paymentStatus(mine).label} tone={paymentStatus(mine).tone} /></View> : null}
          {mine?.state === 'paid' ? (
            <>
              <Text style={{ color: t.fg, fontSize: 20, fontWeight: '700', marginVertical: 8 }}>Thank you. {formatMoney(mine.amountMinor, mine.currency)} arrived.</Text>
              <Button label="Done" onPress={() => router.back()} />
            </>
          ) : mine?.state === 'failed' || mine?.state === 'expired' ? (
            <>
              <Body>Nothing was taken.</Body>
              <Button label="Try again" onPress={() => setOpened(null)} />
            </>
          ) : (
            <>
              <Body>{stripe ? 'You pay on the payment page. If it did not open by itself, open it here. This screen changes when Stripe confirms it.' : 'You pay on the payment page. If it did not open by itself, open it here. It counts here once an admin confirms it.'}</Body>
              <Actions>
                <Button label="Open the payment page" onPress={() => void Linking.openURL(opened.url)} />
                {stripe ? <Button label="Check now" kind="secondary" onPress={() => void act((s, tok) => s.api.checkPayment(tok, opened.paymentId))} /> : null}
                <Button label="Not now" kind="ghost" onPress={() => router.back()} />
              </Actions>
            </>
          )}
        </Card>
      ) : null}
    </Screen>
  );
}
