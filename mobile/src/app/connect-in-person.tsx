/**
 * Connect in person: the offline, in-person VRC ceremony, driven step-by-step.
 * One person goes first (generates the request), the other second (the accept).
 * Identity codes and the signed handshake are exchanged as chunked QR frames.
 *
 * One code is one QR frame and one photo. The presenter holds a code on screen
 * until the other person has photographed it, then taps "Next code": a photo
 * takes longer than a few seconds, so auto-advancing the frames would leave the
 * scanner re-photographing whichever code happened to be up.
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

/** "code 2 of 3" for a chunked-exchange frame, or null for any other QR text. */
function frameOf(text: string): string | null {
  const p = text.trim().split('|');
  if (p.length !== 5 || p[0] !== 'coactos-rex') return null;
  const index = Number(p[2]);
  const count = Number(p[3]);
  if (!Number.isInteger(index) || !Number.isInteger(count) || index < 0 || count < 1) return null;
  return `code ${index + 1} of ${count}`;
}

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
  const [scanStatus, setScanStatus] = useState<string | null>(null);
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
    if (ceremony.step === 'failed') setError(ceremony.error);
  };

  const advance = async () => {
    const ceremony = c.current;
    if (!ceremony || busy) return;
    setBusy(true);
    try { await ceremony.advance(); refresh(); } finally { setBusy(false); }
  };

  const startScan = () => {
    setError(null);
    setScanStatus(null);
    setScanning(true);
  };

  const onScan = async (text: string) => {
    const ceremony = c.current;
    if (!ceremony) return;
    const which = frameOf(text);
    const before = ceremony.scanProgress?.received ?? 0;
    try {
      await ceremony.scan(text);
      refresh();
      if (ceremony.step === 'done') { router.back(); return; }
      if (!ceremony.step.startsWith('scan-')) {
        // The payload is complete — the next step is ours to show.
        setScanning(false);
        setScanStatus(null);
        return;
      }
      // Still collecting frames: say what this photo was, then let them line up
      // the next one (the camera re-opens only when they tap).
      const after = ceremony.scanProgress?.received ?? 0;
      if (!which) {
        setScanStatus('That QR code is not part of this exchange. Point the camera at their screen and try again.');
      } else if (after > before) {
        setScanStatus(`✓ Captured ${which}. Ask them to tap “Next code”, then take the next photo.`);
      } else {
        setScanStatus(`You already captured ${which}. Ask them to tap “Next code”, then take a new photo.`);
      }
      setScanning(false);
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

      {step.startsWith('show-') && svgs[frameIndex] ? (
        <Card>
          <Body muted style={{ fontSize: 13 }}>
            {frames.length > 1
              ? `Code ${frameIndex + 1} of ${frames.length} — hold it on screen for their photo, then tap “Next code”.`
              : 'Hold this code on screen for their photo.'}
          </Body>
          <View style={{ backgroundColor: '#fff', padding: 12, borderRadius: 12, alignSelf: 'center', marginTop: 12 }}>
            <SvgXml xml={svgs[frameIndex]} width={260} height={260} />
          </View>
          {frames.length > 1 ? (
            <Button label="Next code" onPress={() => setFrameIndex((i) => (i + 1) % frames.length)} />
          ) : null}
          <Button label="They're done scanning — continue" kind="secondary" onPress={() => void advance()} busy={busy} />
        </Card>
      ) : null}

      {!step.startsWith('show-') && step !== 'done' && step !== 'failed' ? (
        scanning ? (
          <QrScanner
            message={scanStatus ?? 'Point the camera at their code and take a photo.'}
            onData={(text) => void onScan(text)}
            onClose={() => { setScanning(false); setScanStatus(null); }}
          />
        ) : (
          <>
            {scanStatus ? <Body muted>{scanStatus}</Body> : null}
            <Button label={scanStatus ? 'Take the next photo' : 'Scan their code'} onPress={startScan} />
          </>
        )
      ) : null}

      {step === 'done' ? <Card><Body style={{ fontWeight: '600' }}>You are connected — verified in person.</Body></Card> : null}

      <Button label="Done" kind="ghost" onPress={() => router.back()} />
    </ScrollView>
  );
}
