/**
 * Linked browsers. Phone: every computer signed in as you here, with sign-out.
 * Web: this browser's link, and the option to sign it out.
 */
import { useCallback, useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import type { LinkedDevice } from '@coactos/client-core';
import { useOrg } from '../../../org-context';
import { IS_WEB, browserClient } from '../../../session';
import { Body, Button, Card, ErrorText, Screen, useTheme } from '../../../ui';

export default function Devices() {
  const t = useTheme();
  const router = useRouter();
  const { session } = useOrg();
  const [devices, setDevices] = useState<LinkedDevice[]>([]);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!session) return;
    try {
      setDevices((await session.api.devices(await session.token())).devices);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [session]);
  useEffect(() => { void load(); }, [load]);

  const revoke = async (d: LinkedDevice) => {
    if (!session) return;
    setError(null);
    try {
      if (IS_WEB && d.current) {
        await (await browserClient()).unlink();
        router.replace('/link');
        return;
      }
      await session.api.revokeDevice(await session.token(), d.id);
      await load();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const active = devices.filter((d) => d.active);
  return (
    <Screen title={IS_WEB ? 'This browser' : 'Signed-in computers'} onBack={() => router.back()}>
      <Body muted>
        {IS_WEB
          ? 'This browser was allowed by your phone to act as you in this organization. It never holds your identity or keys.'
          : 'Browsers you allowed to act as you in this organization. To add one, open this organization’s address on the computer and scan the code with this app.'}
      </Body>
      <ErrorText error={error} />
      {active.length === 0 ? <Body muted>No computers are signed in.</Body> : null}
      {active.map((d) => (
        <Card key={d.id}>
          <Text style={{ color: t.fg, fontSize: 16, fontWeight: '600' }}>{d.label}{d.current ? '  (this browser)' : ''}</Text>
          <Text style={{ color: t.muted, fontSize: 13, marginTop: 2 }}>
            Code {d.fingerprint} · until {new Date(d.expiresAt).toLocaleDateString()}
            {d.lastUsedAt ? ` · last used ${new Date(d.lastUsedAt).toLocaleString()}` : ''}
          </Text>
          <View style={{ marginTop: 4 }}>
            <Button label={d.current ? 'Sign out this browser' : 'Sign this computer out'} kind="link" onPress={() => void revoke(d)} />
          </View>
        </Card>
      ))}
    </Screen>
  );
}
