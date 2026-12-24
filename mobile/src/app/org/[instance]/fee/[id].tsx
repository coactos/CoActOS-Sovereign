/** For those who manage payments: who has paid a membership fee, and who is behind. */
import { useState } from 'react';
import { Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import type { FeeStanding } from '@coactos/client-core';
import { dayOf, itemPrice } from '../../../../payment-words';
import { useLoad } from '../../../../use-load';
import { Badge, Body, Button, ErrorText, Screen, Segmented, useTheme } from '../../../../ui';

const LABEL: Record<FeeStanding['standing'], string> = { paid: 'Paid', behind: 'Behind', never: 'Not paid yet' };
const SHOWN = 50;

export default function Fee() {
  const t = useTheme();
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id: string }>();
  const { data, error, act } = useLoad((s, tok) => s.api.feeStanding(tok, id), [id]);
  const [show, setShow] = useState<FeeStanding['standing']>('behind');
  const [limit, setLimit] = useState(SHOWN);
  const [recording, setRecording] = useState<string | null>(null);
  const count = (s: FeeStanding['standing']) => (data?.members ?? []).filter((m) => m.standing === s).length;
  const list = (data?.members ?? []).filter((m) => m.standing === show);
  return (
    <Screen title={data?.item.name ?? 'Membership fee'} onBack={() => router.back()}>
      <ErrorText error={error} />
      {data ? (
        <>
          <Body muted>{itemPrice(data.item)}. What to do about an unpaid fee is up to you: it limits nothing in CoActOS.</Body>
          <Segmented label="Show" hideLabel value={show} onChange={(v) => { setShow(v); setLimit(SHOWN); }}
            options={(['behind', 'never', 'paid'] as const).map((k) => [k, `${LABEL[k]} (${count(k)})`])} />
          {!list.length ? <Body muted>No one.</Body> : null}
          {list.slice(0, limit).map((m) => (
            <View key={m.did} style={{ paddingVertical: 10, borderBottomWidth: 1, borderColor: t.border }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                <Text style={{ color: t.fg, fontSize: 16, flex: 1 }}>{m.displayName}</Text>
                <Badge label={LABEL[m.standing]} tone={m.standing === 'paid' ? 'ok' : m.standing === 'behind' ? 'warm' : 'muted'} />
              </View>
              {m.coversUntil ? <Text style={{ color: t.muted, fontSize: 14 }}>Paid until {dayOf(m.coversUntil)}</Text> : null}
              {m.standing === 'paid' ? null : recording === m.did
                ? <Button label={`Yes, ${m.displayName} paid ${itemPrice({ ...data.item, period: 'one_time' })}`} kind="secondary" onPress={() => void act((s, tok) => s.api.recordPayment(tok, { itemId: id, did: m.did })).then((ok) => ok && setRecording(null))} />
                : <Button label="Paid another way" kind="link" onPress={() => setRecording(m.did)} />}
            </View>
          ))}
          {list.length > limit ? <Button label="Show more" kind="link" onPress={() => setLimit(limit + SHOWN)} /> : null}
        </>
      ) : null}
    </Screen>
  );
}
