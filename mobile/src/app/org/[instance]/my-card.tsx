/** Showing your membership card: someone scans it and this organization confirms, live, that you are a member. */
import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, View } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import { SvgXml } from 'react-native-svg';
import QRCode from 'qrcode';
import { useOrg } from '../../../org-context';
import { MemberCard } from '../../../member-card';
import { useLoad } from '../../../use-load';
import { Body, Button, Card, ErrorText, Screen, useTheme } from '../../../ui';

export default function MyCard() {
  const t = useTheme();
  const router = useRouter();
  const { me } = useOrg();
  const { data, error, session } = useLoad((s, tok) => (me ? s.api.member(tok, me.did) : Promise.resolve(null)), [me?.did]);
  const [code, setCode] = useState<{ svg: string; until: number } | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now());

  const present = useCallback(async () => {
    if (!session) return;
    setFailed(null); setCode(null);
    try {
      const { url, expiresAt } = await session.api.presentCard(await session.token());
      setCode({ svg: await QRCode.toString(url, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' }), until: Date.parse(expiresAt) });
      setNow(Date.now());
    } catch (e) { setFailed((e as Error).message); }
  }, [session]);
  useFocusEffect(useCallback(() => { void present(); }, [present]));
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 5000); return () => clearInterval(timer); }, []);
  const expired = code !== null && code.until <= now;

  return (
    <Screen title="My membership card" onBack={() => router.back()}>
      <ErrorText error={error ?? failed} />
      {data && me ? <MemberCard member={data} orgName={me.org.name} /> : null}
      <Card>
        <View style={{ alignSelf: 'center', width: 252, height: 252, padding: 6, borderRadius: 14, backgroundColor: '#ffffff', alignItems: 'center', justifyContent: 'center', opacity: expired ? 0.12 : 1 }}
          accessible accessibilityRole="image" accessibilityLabel="Code that confirms your membership">
          {code ? <SvgXml xml={code.svg} width={240} height={240} /> : failed ? null : <ActivityIndicator color={t.accent} />}
        </View>
        <Body style={{ textAlign: 'center', marginTop: 12 }}>
          {expired ? 'This code has run out.' : `Anyone can scan this with their phone’s camera. ${me?.org.name ?? 'The organization'} then confirms your name and that you’re a member right now.`}
        </Body>
        <Body muted style={{ textAlign: 'center', marginBottom: 0 }}>{expired ? 'Make a new one to show your card again.' : 'The code works for 5 minutes. It doesn’t show your profile or skills.'}</Body>
        {expired || failed ? <Button label="New code" onPress={() => void present()} /> : null}
      </Card>
    </Screen>
  );
}
