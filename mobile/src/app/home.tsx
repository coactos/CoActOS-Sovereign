/** Phone home: your identity and the organizations you belong to (the organization switcher). */
import { useCallback, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import type { VtaSummary } from '@coactos/vta-core';
import { getDevice, type SavedInstance } from '../device';
import { orgParam } from '../session';
import { Body, Button, Card, Screen, shortDid, useTheme } from '../ui';

export default function Home() {
  const t = useTheme();
  const router = useRouter();
  const [vta, setVta] = useState<VtaSummary | null>(null);
  const [orgs, setOrgs] = useState<SavedInstance[]>([]);

  useFocusEffect(useCallback(() => {
    void (async () => {
      const d = await getDevice();
      setVta(await d.vta.getVta());
      setOrgs(await d.instances.list());
    })();
  }, []));

  return (
    <Screen title="CoActOS">
      {vta ? (
        <Card>
          <Text style={{ color: t.fg, fontSize: 18, fontWeight: '600' }}>{vta.name}</Text>
          <Text style={{ color: t.muted, fontSize: 12, marginTop: 4 }} selectable>{shortDid(vta.did)}</Text>
        </Card>
      ) : null}
      <Text style={{ color: t.fg, fontSize: 18, fontWeight: '600', marginVertical: 8 }}>Your organizations</Text>
      {orgs.length === 0 ? <Body muted>You haven’t joined an organization yet. Scan an invitation or setup code to begin.</Body> : null}
      {orgs.map((o) => (
        <Pressable key={o.url} onPress={() => router.push(`/org/${orgParam(o.url)}`)} accessibilityRole="button">
          <Card>
            <Text style={{ color: t.fg, fontSize: 16, fontWeight: '600' }}>{o.orgName}</Text>
            <Text style={{ color: t.muted, fontSize: 13 }}>{new URL(o.url).host}{o.role === 'founding_admin' ? ' · founding admin' : ''}</Text>
          </Card>
        </Pressable>
      ))}
      <Button label="Scan a code or paste a link" onPress={() => router.push('/add')} />
      <Body muted style={{ marginTop: 8, fontSize: 13 }}>Use this to join an organization, set one up, or sign in on a computer.</Body>
      <View style={{ marginTop: 16 }}>
        <Button label="Lobby" onPress={() => router.push('/spaces')} />
        <Button label="Profile" onPress={() => router.push('/profile')} />
        <Button label="Connections" onPress={() => router.push('/connections')} />
        <Button label="PersonalSpace" onPress={() => router.push('/personal')} />
        <Button label="Show my recovery phrase" kind="link" onPress={() => router.push('/phrase')} />
        <Button label="Diagnostics" kind="link" onPress={() => router.push('/diagnostics')} />
      </View>
    </Screen>
  );
}
