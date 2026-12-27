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
import { Choices, Opening, Words } from '../opening';
import { Button, ErrorText, useTheme } from '../ui';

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
    <Opening title={orgName ? `Sign in to ${orgName}` : 'Sign in'}>
      <Words muted>On your phone, open CoActOS and press “Scan a code”. Your identity stays on your phone, and this browser can then act as you here.</Words>
      <View style={{ alignSelf: 'center', backgroundColor: '#fff', padding: 12, borderRadius: 18, borderWidth: 1, borderColor: t.border, width: 266, height: 266, marginBottom: 18 }}>
        {qr ? <SvgXml xml={qr.svg} width={240} height={240} /> : null}
      </View>
      <Words muted>Then check that your phone shows:</Words>
      <Text style={{ color: t.fg, fontSize: 22, fontWeight: '700', letterSpacing: 2, textAlign: 'center', marginBottom: 18 }}>{qr?.fingerprint ?? '…'}</Text>
      <ErrorText error={error} />
      {error ? <Choices><Button full label="Try again" onPress={() => setAttempt((a) => a + 1)} /></Choices>
        : <Words muted>Waiting for your phone. The code works for 5 minutes.</Words>}
    </Opening>
  );
}
