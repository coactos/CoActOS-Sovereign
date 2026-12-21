/**
 * Connect in person: the offline, in-person VRC ceremony, driven step-by-step.
 * One person goes first (generates the request), the other second (the accept).
 * Identity codes and the signed handshake are exchanged as chunked QR frames.
 *
 * The presenter's frames cycle on their own every few seconds while the other phone's
 * camera stays open (QrScanner, continuous), so the scanner meets each code as it comes
 * around; "Next code" moves on at once when both are ready. A code still in view is
 * deduplicated by the scanner and ignored by the frame decoder, so it is never counted
 * twice. On iOS the scanner is a full-screen native overlay (the WebView's camera cannot
 * carry the exchange there — see `qr-scanner.tsx`), and it shows the captured count
 * itself; on Android and in a browser the preview sits inside this screen.
 */
import { useEffect, useRef, useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { SvgXml } from 'react-native-svg';
import QRCode from 'qrcode';
import { ConnectionCeremony, type Role } from '../connection-ceremony';
import { realCeremonyActions } from '../relationship-ceremony';
import { Body, Button, Card, ErrorText, SectionTitle, useTheme } from '../ui';
import { QrScanner } from '../qr-scanner';
import { usingNativeScanner } from '../native-qr';

const STEP_TEXT: Record<string, string> = {
  'show-identity': 'Show your code',
  'scan-identity': 'Scan their code',
  'show-request': 'Show your signed request',
  'scan-request': 'Scan their request',
  'show-accept': 'Show your signed acceptance',
  'scan-accept': 'Scan their acceptance',
  'show-vrc': 'Show your VRC',
  'scan-vrc': 'Scan their VRC',
  done: 'Connected',
  failed: 'Something went wrong',
};

export default function ConnectInPerson() {
  const t = useTheme();
  const router = useRouter();
  const [role, setRole] = useState<Role | null>(null);
  const [step, setStep] = useState('role');
  const [frames, setFrames] = useState<string[]>([]);
  const [svgs, setSvgs] = useState<string[]>([]);
  const [frameIndex, setFrameIndex] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [scanning, setScanning] = useState(false);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<{ received: number; count: number } | null>(null);
  const [paused, setPaused] = useState(false);
  const c = useRef<ConnectionCeremony | null>(null);

  useEffect(() => {
    let live = true;
    setFrameIndex(0);
    setSvgs([]);
    void (async () => {
      const out: string[] = [];
      for (const f of frames) {
        try { out.push(await QRCode.toString(f, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' })); }
        catch { out.push(''); }
      }
      if (live) setSvgs(out);
    })();
    return () => { live = false; };
  }, [frames]);

  // Cycle the presenter's frames: the other phone holds its camera on this screen, so
  // each code comes around on its own and a hand-off needs no choreographed taps.
  // "Next code" on the card does the same thing at once for whoever wants to hurry.
  useEffect(() => {
    if (!step.startsWith('show-') || frames.length <= 1 || paused) return;
    const id = setInterval(() => setFrameIndex((i) => (i + 1) % frames.length), 4000);
    return () => clearInterval(id);
  }, [step, frames, paused]);

  const begin = async (r: Role) => {
    setBusy(true); setError(null);
    try {
      const ceremony = new ConnectionCeremony(r, realCeremonyActions);
      c.current = ceremony;
      await ceremony.start();
      if (ceremony.step === 'failed') throw new Error(ceremony.error ?? 'Failed to start.');
      setRole(r);
      setStep(ceremony.step);
      setFrames(ceremony.framesToShow());
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  };

  const refresh = () => {
    const ceremony = c.current;
    if (!ceremony) return;
    setStep(ceremony.step);
    setFrames(ceremony.framesToShow());
    setProgress(ceremony.scanProgress);
    setPaused(false);
    if (ceremony.step === 'failed') setError(ceremony.error);
  };

  const advance = async () => {
    const ceremony = c.current;
    if (!ceremony || busy) return;
    setBusy(true);
    try { await ceremony.advance(); refresh(); } finally { setBusy(false); }
  };

  const onScan = async (text: string) => {
    const ceremony = c.current;
    if (!ceremony || busy) return;
    try {
      await ceremony.scan(text);
      refresh();
      if (ceremony.step === 'done') router.back();
    } catch (e) { setError((e as Error).message); }
  };

  // The scanner's own line. On iOS the scanner is a full-screen native overlay that covers
  // this card, so its line carries the count; the WebView preview leaves room for the
  // accent line above it and only says what is happening.
  const nativeScanner = usingNativeScanner();
  const scanMessage = progress
    ? (nativeScanner ? `✓ Captured ${progress.received} of ${progress.count} — keep holding still…` : 'Reading the next code…')
    : 'Point the camera at their code and hold still.';

  if (!role) {
    return (
      <ScrollView style={{ backgroundColor: t.bg }} contentContainerStyle={{ padding: 20, paddingTop: 72 }}>
        <Text accessibilityRole="header" style={{ fontSize: 28, fontWeight: '800', color: t.fg, marginBottom: 8 }}>Connect in person</Text>
        <Body muted>Meet, exchange codes, and each sign that you know the other. One of you goes first, the other second.</Body>
        <SectionTitle>Who goes first?</SectionTitle>
        <Button label="I'll show first (I start)" onPress={() => void begin('initiator')} busy={busy} />
        <Button label="I'll scan first (they start)" kind="secondary" onPress={() => void begin('responder')} busy={busy} />
        <ErrorText error={error} />
        <Button label="Cancel" kind="ghost" onPress={() => router.back()} />
      </ScrollView>
    );
  }

  return (
    <ScrollView style={{ backgroundColor: t.bg }} contentContainerStyle={{ padding: 20, paddingTop: 72 }}>
      <Text accessibilityRole="header" style={{ fontSize: 24, fontWeight: '800', color: t.fg, marginBottom: 8 }}>{step === 'done' ? 'Connected' : 'Connect in person'}</Text>
      <Body muted>{STEP_TEXT[step] ?? step}</Body>
      <ErrorText error={error} />

      {step.startsWith('show-') && svgs[frameIndex] ? (
        <Card>
          <Body muted style={{ fontSize: 13 }}>
            Showing code {frameIndex + 1} of {frames.length}{frames.length > 1 ? ' — it cycles on its own; hold the screen steady and let them scan, or tap “Next code”.' : '.'}
          </Body>
          <View style={{ backgroundColor: '#fff', padding: 12, borderRadius: 12, alignSelf: 'center', marginTop: 12 }}>
            <SvgXml xml={svgs[frameIndex]} width={240} height={240} />
          </View>
          {frames.length > 1 ? (
            <>
              <Button label="Next code" onPress={() => setFrameIndex((i) => (i + 1) % frames.length)} />
              <Button label={paused ? 'Resume cycling' : 'Pause cycling'} kind="link" onPress={() => setPaused((v) => !v)} />
            </>
          ) : null}
          <Button label="They're done scanning — continue" kind="secondary" onPress={() => void advance()} busy={busy} />
        </Card>
      ) : null}

      {!step.startsWith('show-') && step !== 'done' && step !== 'failed' ? (
        scanning ? (
          <>
            {/* The native iOS scanner is a full-screen overlay and shows the count itself
                (it is the `message` below); the WebView preview leaves room for this line. */}
            {progress && !nativeScanner ? (
              <Text style={{ color: t.accent, fontWeight: '700', marginBottom: 8 }}>✓ Captured {progress.received} of {progress.count} — keep holding still…</Text>
            ) : null}
            <QrScanner
              continuous
              message={scanMessage}
              onData={(text) => onScan(text)}
              onClose={() => setScanning(false)}
            />
          </>
        ) : (
          <Button label="Scan their code" onPress={() => { setScanning(true); setError(null); }} />
        )
      ) : null}

      {step === 'done' ? <Card><Body style={{ fontWeight: '600' }}>You are connected — verified in person.</Body></Card> : null}

      <Button label="Done" kind="ghost" onPress={() => router.back()} />
    </ScrollView>
  );
}