/**
 * The wallet on this phone: what the person's identity holds, from every
 * organization — people they know (relationship credentials), memberships,
 * and signatures. Nothing here is read from the instance.
 */
import { useCallback, useState } from 'react';
import { Text, View } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import type { HeldCredential, HeldRelationship } from '@coactos/vta-core';
import { IS_WEB } from '../../../session';
import { getDevice } from '../../../device';
import { Badge, Body, Card, ErrorText, Screen, SectionTitle, shortDid, useTheme } from '../../../ui';

export default function Wallet() {
  const t = useTheme();
  const router = useRouter();
  const [data, setData] = useState<{ did: string; name: string; people: HeldRelationship[]; memberships: HeldCredential[]; signatures: number } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useFocusEffect(useCallback(() => {
    if (IS_WEB) return;
    void (async () => {
      try {
        const d = await getDevice();
        const vta = await d.vta.getVta();
        setData({
          did: vta?.did ?? '', name: vta?.name ?? '',
          people: await d.vta.listRelationships(), memberships: await d.vta.listCredentials(), signatures: (await d.vta.listSignatures()).length,
        });
      } catch (e) {
        setError((e as Error).message);
      }
    })();
  }, []));

  if (IS_WEB) {
    return <Screen title="Wallet" onBack={() => router.back()}><Body>Your wallet is on your phone: open the CoActOS app to see it.</Body></Screen>;
  }
  return (
    <Screen title="Wallet" onBack={() => router.back()}>
      <ErrorText error={error} />
      {data ? (
        <>
          <Card>
            <Text style={{ color: t.fg, fontSize: 17, fontWeight: '600' }}>{data.name}</Text>
            <Text style={{ color: t.muted, fontSize: 12 }} selectable>{shortDid(data.did)}</Text>
            <Text style={{ color: t.muted, fontSize: 13, marginTop: 4 }}>Held on this phone, signed with your identity. It goes with you to any organization.</Text>
          </Card>

          <SectionTitle>People you know ({data.people.length})</SectionTitle>
          {!data.people.length ? <Body muted>No one yet. People you connect with appear here once you have a relationship credential for them (Connections).</Body> : null}
          {data.people.map((p) => (
            <View key={p.peerDid} style={{ paddingVertical: 8, borderBottomWidth: 0.5, borderColor: t.border }}>
              <View style={{ flexDirection: 'row', alignItems: 'center' }}>
                <Text style={{ color: t.fg, fontSize: 16, fontWeight: '600', flex: 1 }}>{p.peerName || shortDid(p.peerDid)}</Text>
                {p.verified ? <Badge label="Both credentials held" tone="ok" /> : <Badge label="Waiting for theirs" />}
              </View>
              <Text style={{ color: t.muted, fontSize: 13 }}>
                {p.method === 'in_person' ? 'Met in person' : 'Confirmed remotely'} · since {new Date(p.establishedAt * 1000).toLocaleDateString()}
              </Text>
            </View>
          ))}

          <SectionTitle>Memberships ({data.memberships.length})</SectionTitle>
          {data.memberships.map((c) => (
            <View key={c.uuid} style={{ paddingVertical: 6, flexDirection: 'row', alignItems: 'center' }}>
              <Text style={{ color: t.fg, flex: 1, fontSize: 14 }}>{(c.role ?? 'member').replace('_', ' ')} of {shortDid(c.memberOf ?? c.issuerDid)}</Text>
              {c.status === 'revoked' ? <Badge label="Ended" tone="danger" /> : <Badge label="Current" tone="ok" />}
            </View>
          ))}

          <SectionTitle>Signatures</SectionTitle>
          <Body muted>{data.signatures} signed acts (agreements, decision records, role assignments, minutes) held on this phone.</Body>
        </>
      ) : null}
    </Screen>
  );
}
