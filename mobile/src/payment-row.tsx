/** One payment in a list, with what can be done about it. */
import type { ReactNode } from 'react';
import { Text, View } from 'react-native';
import { formatMoney, type Payment } from '@coactos/client-core';
import { dayOf, paymentStatus, renewalWords } from './payment-words';
import { Actions, Badge, Card, useTheme } from './ui';

export function PaymentRow({ payment: p, title, children }: { payment: Payment; title: string; children?: ReactNode }) {
  const t = useTheme();
  const status = paymentStatus(p);
  const renewal = renewalWords(p);
  return (
    <Card>
      <View style={{ flexDirection: 'row', gap: 12 }}>
        <Text style={{ color: t.fg, fontSize: 16, lineHeight: 22, fontWeight: '600', flex: 1 }}>{title}</Text>
        <Text style={{ color: t.fg, fontSize: 16, lineHeight: 22, fontWeight: '700' }}>{formatMoney(p.amountMinor, p.currency)}</Text>
      </View>
      {p.reason ? <Text style={{ color: t.fg, fontSize: 15, lineHeight: 21 }}>{p.reason}</Text> : null}
      <Text style={{ color: t.muted, fontSize: 14, lineHeight: 20 }}>
        {dayOf(p.paidAt ?? p.createdAt)}{renewal ? `. ${renewal}` : ''}{p.refundedMinor && p.state === 'paid' ? `. ${formatMoney(p.refundedMinor, p.currency)} refunded` : ''}
      </Text>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', marginTop: 6 }}>
        <Badge label={status.label} tone={status.tone} />
        {p.test ? <Badge label="Test, no real money" tone="warm" /> : null}
      </View>
      {children ? <Actions>{children}</Actions> : null}
    </Card>
  );
}
