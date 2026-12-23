/** Agreements in the organization or one group. */
import { Pressable, Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { AGREEMENT_KINDS } from '@coactos/client-core';
import { useOrg } from '../../../org-context';
import { useLoad } from '../../../use-load';
import { orgParam } from '../../../session';
import { Badge, Body, Button, ErrorText, Screen, useTheme } from '../../../ui';

export default function Agreements() {
  const t = useTheme();
  const router = useRouter();
  const { circleId } = useLocalSearchParams<{ circleId?: string }>();
  const { me } = useOrg();
  const { data, error, session } = useLoad((s, tok) => s.api.agreements(tok, { circleId: circleId || undefined }), [circleId]);
  const base = session ? `/org/${orgParam(session.instance)}` : '';
  const list = data?.agreements ?? [];
  return (
    <Screen title="Agreements" onBack={() => router.back()}>
      <ErrorText error={error} />
      {circleId || me?.can['agreement.manage'] ? <Button label="New agreement" onPress={() => router.push(`${base}/new-agreement${circleId ? `?circleId=${circleId}` : ''}` as never)} /> : null}
      {data && !list.length ? <Body muted style={{ marginTop: 12 }}>No agreements yet.</Body> : null}
      {list.map((a) => (
        <Pressable key={a.id} accessibilityRole="button" onPress={() => router.push(`${base}/agreement/${a.id}` as never)}
          style={{ paddingVertical: 10, borderBottomWidth: 0.5, borderColor: t.border, opacity: a.retired ? 0.6 : 1 }}>
          <Text style={{ color: t.fg, fontSize: 16, fontWeight: '600' }}>{a.title}</Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', marginTop: 4, alignItems: 'center' }}>
            <Badge label={AGREEMENT_KINDS[a.kind]} />
            {a.retired ? <Badge label="Retired" />
              : a.activeVersion ? <Badge label={`In force · v${a.activeVersion}`} tone="ok" />
              : a.pendingVersion ? <Badge label="Being signed" tone="accent" /> : <Badge label="Draft" />}
            {a.pendingVersion && a.activeVersion ? <Badge label={`v${a.pendingVersion} being signed`} tone="accent" /> : null}
            {a.youNeedToSign ? <Badge label="Waiting for you" tone="danger" /> : null}
            {a.circleName && !circleId ? <Text style={{ color: t.muted, fontSize: 13 }}>{a.circleName}</Text> : null}
          </View>
        </Pressable>
      ))}
    </Screen>
  );
}
