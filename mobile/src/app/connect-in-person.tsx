/**
 * Connect in person: the offline, in-person VRC ceremony, driven step-by-step.
 * One person goes first (generates the request), the other second (the accept).
 * Identity codes and the signed handshake are exchanged as chunked QR frames.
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
  const [error, setError] = useState<string | null>(null);
  const [scanning, setScanning] = useState(false);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<{ received: number; count: number } | null>(null);
  const c = useRef<ConnectionCeremony | null>(null);

  useEffect(() => {
    let live = true;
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

  // A payload that does not fit in one frame is shown all at once, side by side, so a
  // scanner reads each without depending on any timed auto-advance.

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

      {step.startsWith('show-') && svgs.length ? (
        <Card>
          <Body muted style={{ fontSize: 13 }}>
            {svgs.length === 1
              ? 'Show this code — hold still and let them scan.'
              : `Show all ${svgs.length} codes — hold still and let them scan each.`}
          </Body>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: 8, marginTop: 12 }}>
            {svgs.map((s, i) => (
              <View key={i} style={{ backgroundColor: '#fff', padding: 8, borderRadius: 12 }}>
                <SvgXml xml={s} width={svgs.length <= 2 ? 150 : 104} height={svgs.length <= 2 ? 150 : 104} />
              </View>
            ))}
          </View>
          <Button label="They're done scanning — continue" kind="secondary" onPress={() => void advance()} busy={busy} />
        </Card>
      ) : null}

      {!step.startsWith('show-') && step !== 'done' && step !== 'failed' ? (
        scanning ? (
          <>
            {progress
              ? <Text style={{ color: t.accent, fontWeight: '700', marginBottom: 8 }}>✓ Captured {progress.received} of {progress.count} — keep holding still…</Text>
              : <Body muted style={{ marginBottom: 8 }}>Point the camera at their code and hold still.</Body>}
            <QrScanner continuous onData={(text) => void onScan(text)} onClose={() => setScanning(false)} />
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