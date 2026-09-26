/** Confirm you know someone: show your code to a person you are with, or answer requests waiting for you. */
import { useState } from 'react';
import { Pressable, Text } from 'react-native';
import { useRouter } from 'expo-router';
import { useLoad } from '../../../use-load';
import { IS_WEB, orgParam } from '../../../session';
import { getDevice } from '../../../device';
import { Body, Button, ErrorText, Screen, SectionTitle, useTheme } from '../../../ui';

const STATUS: Record<string, string> = {
  paired: 'waiting for a confirmation', requested: 'waiting for a confirmation', accepted: 'exchanging credentials',
};

export default function Connect() {
  const t = useTheme();
  const router = useRouter();
  const { data, error, session } = useLoad((s, tok) => s.api.pendingConnections(tok), []);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const base = session ? `/org/${orgParam(session.instance)}` : '';

  const showCode = async () => {
    if (!session) return;
    setBusy(true);
    setErr(null);
    try {
      const r = await (await getDevice()).client.startInPersonConnection(session.instance);
      router.push(`${base}/connection/${r.session.id}?code=${encodeURIComponent(r.link!)}` as never);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen title="People you know" onBack={() => router.back()}>
      <Body>
        When you know someone, you can both confirm it. Each of you then holds a credential, signed with your own identity,
        that you know each other: a web of trust between people, which no organization issues or can take away.
      </Body>
      {IS_WEB ? <Body muted>Do this on your phone: it signs with your identity, which the browser does not hold.</Body> : (
        <>
          <SectionTitle>With someone next to you</SectionTitle>
          <Button label="Show my code" busy={busy} onPress={() => void showCode()} />
          <Button label="Scan their code" kind="secondary" onPress={() => router.push('/add' as never)} />
          <Body muted style={{ fontSize: 13 }}>For someone who is not with you, open their page under Members and choose “We know each other”.</Body>
        </>
      )}
      <ErrorText error={err ?? error} />
      {data?.sessions.length ? (
        <>
          <SectionTitle>Waiting</SectionTitle>
          {data.sessions.map((s) => (
            <Pressable key={s.id} accessibilityRole="button" onPress={() => router.push(`${base}/connection/${s.id}` as never)}
              style={{ paddingVertical: 10, borderBottomWidth: 0.5, borderColor: t.border }}>
              <Text style={{ color: t.fg, fontSize: 16, fontWeight: '600' }}>{s.peer?.displayName ?? 'Someone'}</Text>
              <Text style={{ color: t.muted, fontSize: 13 }}>
                {s.you === 'responder' && s.status === 'requested' ? 'says you know each other — tap to answer' : STATUS[s.status] ?? s.status}
              </Text>
            </Pressable>
          ))}
        </>
      ) : null}
      {!IS_WEB ? <Button label="Your wallet" kind="link" onPress={() => router.push(`${base}/wallet` as never)} /> : null}
    </Screen>
  );
}
