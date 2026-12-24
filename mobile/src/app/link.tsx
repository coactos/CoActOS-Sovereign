/**
 * Web: sign this browser in by scanning a QR code with the CoActOS phone app.
 * (On the phone this route just goes home.)
 */
import { useEffect, useRef, useState } from 'react';
import { Text, View } from 'react-native';
import { Redirect, useRouter } from 'expo-router';
import { SvgXml } from 'react-native-svg';
import QRCode from 'qrcode';
import { IS_WEB, browserClient } from '../session';
import { browserLabel, chatKeys } from '../browser-key';
import { Body, Button, Card, ErrorText, Screen, useTheme } from '../ui';

export default function Link() {
  if (!IS_WEB) return <Redirect href="/shell" />;
  return <LinkBrowser />;
}

function LinkBrowser() {
  const t = useTheme();
  const router = useRouter();
  const [orgName, setOrgName] = useState<string | null>(null);
  const [qr, setQr] = useState<{ svg: string; fingerprint: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const abort = useRef<AbortController | null>(null);

  useEffect(() => {
    abort.current = new AbortController();
    (async () => {
      setError(null);
      setQr(null);
      const c = await browserClient();
      // Already linked (and still accepted)? Straight to the app — no QR.
      try { await c.accessToken(); router.replace('/spaces'); return; } catch { /* not linked yet */ }
      setOrgName((await c.api.info()).orgName);
      // The browser's chat key goes into the link, so the phone's approval covers it too.
      const start = await c.startLink(browserLabel(), (await chatKeys(true))!.publicKey);
      setQr({ svg: await QRCode.toString(start.linkUrl, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' }), fingerprint: start.fingerprint });
      await c.waitForApproval(start.sessionId, { signal: abort.current!.signal });
      router.replace('/spaces');
    })().catch((e) => setError((e as Error).message));
    return () => abort.current?.abort();
  }, [attempt, router]);

  return (
    <Screen title={orgName ? `Sign in to ${orgName}` : 'Sign in'}>
      <Body>Your identity stays on your phone. Scan this code with the CoActOS app to let this browser act as you here.</Body>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 24, alignItems: 'flex-start' }}>
        <View style={{ backgroundColor: '#fff', padding: 12, borderRadius: 12, width: 264, height: 264 }}>
          {qr ? <SvgXml xml={qr.svg} width={240} height={240} /> : null}
        </View>
        <View style={{ flex: 1, minWidth: 240 }}>
          <Card>
            <Text style={{ color: t.muted, fontSize: 14 }}>On your phone, open CoActOS → Scan a code. Then check that it shows:</Text>
            <Text style={{ color: t.fg, fontSize: 22, fontWeight: '700', letterSpacing: 2, marginTop: 8 }}>{qr?.fingerprint ?? '…'}</Text>
          </Card>
          <Body muted>Waiting for your phone… The code is valid for 5 minutes.</Body>
          <ErrorText error={error} />
          {error ? <Button label="Try again" onPress={() => setAttempt((a) => a + 1)} /> : null}
        </View>
      </View>
    </Screen>
  );
}
