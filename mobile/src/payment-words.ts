/** How payments are said, in one place. */
import { formatMoney, type Payment, type PaymentItem, type PaymentPeriod } from '@coactos/client-core';

const PER: Record<PaymentPeriod, string> = { one_time: '', monthly: ' a month', annually: ' a year' };

export const itemPrice = (i: Pick<PaymentItem, 'amountMinor' | 'currency' | 'period'>): string =>
  i.amountMinor === null ? 'Any amount' : `${formatMoney(i.amountMinor, i.currency)}${PER[i.period]}`;

export const dayOf = (iso: string): string => new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' });

export type Tone = 'muted' | 'accent' | 'ok' | 'danger' | 'warm';

/** Where a payment stands. For a reimbursement, only what its two people said about it. */
export function paymentStatus(p: Payment): { label: string; tone: Tone } {
  switch (p.state) {
    case 'requested': return { label: 'Asked for', tone: 'warm' };
    case 'sent': return { label: 'Said to be sent', tone: 'accent' };
    case 'received': return { label: 'Arrived', tone: 'ok' };
    case 'declined': return { label: 'Declined', tone: 'muted' };
    case 'cancelled': return { label: 'Taken back', tone: 'muted' };
    case 'pending': return { label: p.provider === 'link' ? 'Waiting for an admin to confirm' : 'Not finished', tone: 'warm' };
    case 'processing': return { label: 'On its way', tone: 'accent' };
    case 'paid': return { label: p.refundedMinor ? 'Paid, partly refunded' : 'Paid', tone: 'ok' };
    case 'failed': return { label: 'Did not go through', tone: 'danger' };
    case 'expired': return { label: 'Not paid', tone: 'muted' };
    case 'refunded': return { label: 'Refunded', tone: 'muted' };
  }
}

export function renewalWords(p: Payment): string | null {
  if (p.kind === 'reimbursement' || p.state !== 'paid') return null;
  const until = p.coversUntil ? dayOf(p.coversUntil) : null;
  if (!until) return null;
  return p.renewal === 'on' ? `Renews around ${until}` : `Paid until ${until}${p.renewal ? '. It does not renew.' : ''}`;
}
