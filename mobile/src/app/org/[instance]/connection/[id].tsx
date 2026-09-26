/**
 * Confirming that two people know each other (a peer relationship). Both
 * phones show the same safety code; each person presses "I know them", which
 * signs with their own identity; then each phone mints a relationship
 * credential about the other and they swap them through the instance.
 * The credentials live in each person's wallet on their phone.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { SvgXml } from 'react-native-svg';
import QRCode from 'qrcode';
import type { ConnectionSession } from '@coactos/client-core';
import { primitives, safetyCode } from '@coactos/vta-core';
import { useOrg } from '../../../../org-context';
import { IS_WEB, orgParam } from '../../../../session';
import { getDevice } from '../../../../device';
import { Badge, Body, Button, Card, ErrorText, Screen, useTheme } from '../../../../ui';

const CLOSED = new Set(['completed', 'declined', 'cancelled', 'expired']);

export default function Connection() {
  const t = useTheme();
  const router = useRouter();
  const { id, code } = useLocalSearchParams<{ id: string; code?: string }>();
  const { session: org } = useOrg();
  const [s, setS] = useState<ConnectionSession | null>(null);
  const [qr, setQr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const syncing = useRef(false);

  const load = useCallback(async () => {
    if (!org) return;
    try {
      let next = (await org.api.connection(await org.token(), id)).session;
      // Once both have confirmed, this phone mints and swaps its credential by itself.
      const needsSync = !IS_WEB && next.request && next.accept && (!next.youUploaded || (next.peerVrc && !next.youReceived));
      if (needsSync && !syncing.current) {
        syncing.current = true;
        try {
          next = await (await getDevice()).client.syncConnection(org.instance, id);
        } finally {
          syncing.current = false;
        }
      }
      setS(next);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [org, id]);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    if (s && CLOSED.has(s.status)) return;
    const timer = setInterval(() => void load(), 2000);
    return () => clearInterval(timer);
  }, [s, load]);
  useEffect(() => {
    if (code) void QRCode.toString(code, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' }).then(setQr);
  }, [code]);

  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (IS_WEB) {
    return (
      <Screen title="Connect with someone" onBack={() => router.back()}>
        <Body>Confirming you know someone is done on your phone: each of you signs with your own identity, which the browser does not hold.</Body>
      </Screen>
    );
  }
  if (!s) return <Screen title="Connect" onBack={() => router.back()}><ErrorText error={error} />{error ? null : <ActivityIndicator />}</Screen>;

  const peer = s.peer;
  const myTurn = !CLOSED.has(s.status) && peer && ((s.you === 'initiator' && !s.request) || (s.you === 'responder' && s.request && !s.accept));
  const waitingForThem = !CLOSED.has(s.status) && peer && !myTurn && !s.accept;
  const swapping = s.status === 'accepted';
  const safety = peer ? safetyCode(primitives.sha256, s.nonce, s.me.did, peer.did) : null;

  return (
    <Screen title={peer ? `You and ${peer.displayName}` : 'Connect in person'} onBack={() => router.back()}>
      {s.status === 'open' ? (
        <>
          <Body>Ask the other person to scan this with the CoActOS app on their phone (Scan a code or paste a link).</Body>
          {qr ? <View style={{ alignItems: 'center', marginVertical: 12, backgroundColor: '#fff', padding: 12, borderRadius: 12 }}><SvgXml xml={qr} width={240} height={240} /></View> : null}
          <Body muted style={{ fontSize: 13 }}>The code works once and expires at {new Date(s.expiresAt).toLocaleTimeString()}.</Body>
        </>
      ) : null}

      {peer ? (
        <Card>
          <Text style={{ color: t.fg, fontSize: 18, fontWeight: '600' }}>{peer.displayName}</Text>
          {s.method === 'in_person' ? (
            <>
              <Text style={{ color: t.muted, fontSize: 13, marginTop: 6 }}>Check that their phone shows the same code:</Text>
              <Text style={{ color: t.fg, fontSize: 32, fontWeight: '700', letterSpacing: 4, textAlign: 'center', marginVertical: 8 }}>{safety}</Text>
            </>
          ) : (
            <Text style={{ color: t.muted, fontSize: 13, marginTop: 4 }}>
              {s.you === 'initiator' ? 'You asked to confirm you know each other.' : `${peer.displayName} says you know each other.`}
            </Text>
          )}
        </Card>
      ) : null}

      {myTurn ? (
        <>
          <Body>
            Only confirm if you really know {peer!.displayName}. You will each hold a credential, signed with your own identity, saying you know each other.
            You can show it anywhere you use this identity.
          </Body>
          <Button label={`I know ${peer!.displayName}`} busy={busy} onPress={() => void act(() => getDevice().then((d) => d.client.confirmConnection(org!.instance, id)))} />
        </>
      ) : null}
      {waitingForThem ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginVertical: 8 }}>
          <ActivityIndicator />
          <Text style={{ color: t.muted }}>Waiting for {peer!.displayName} to confirm on their phone…</Text>
        </View>
      ) : null}
      {swapping ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginVertical: 8 }}>
          <ActivityIndicator />
          <Text style={{ color: t.muted }}>Both confirmed. Exchanging your credentials…</Text>
        </View>
      ) : null}

      {s.status === 'completed' ? (
        <Card>
          <Badge label="Connected" tone="ok" />
          <Text style={{ color: t.fg, fontSize: 16, marginTop: 6 }}>You and {peer?.displayName} each hold a signed credential that you know each other.</Text>
          <Button label="See your wallet" kind="link" onPress={() => router.replace(`/org/${orgParam(org!.instance)}/wallet` as never)} />
        </Card>
      ) : null}
      {s.status === 'declined' ? <Body muted>{s.you === 'initiator' ? `${peer?.displayName} declined.` : 'You declined.'}</Body> : null}
      {s.status === 'cancelled' ? <Body muted>This was cancelled.</Body> : null}
      {s.status === 'expired' ? <Body muted>This attempt expired. Start again when you are together (or from their member page).</Body> : null}

      <ErrorText error={error} />
      {!CLOSED.has(s.status) && s.status !== 'accepted' ? (
        <Button label={s.you === 'responder' && peer ? 'I don’t know them' : 'Cancel'} kind="link"
          onPress={() => void act(async () => org!.api.declineConnection(await org!.token(), id))} />
      ) : null}
    </Screen>
  );
}
