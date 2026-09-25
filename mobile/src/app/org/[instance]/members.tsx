/** Member directory. */
import { useEffect, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import type { MemberSummary } from '@coactos/client-core';
import { useOrg } from '../../../org-context';
import { orgParam } from '../../../session';
import { ErrorText, Field, Screen, shortDid, useTheme } from '../../../ui';

export default function Members() {
  const t = useTheme();
  const router = useRouter();
  const { session, me } = useOrg();
  const [members, setMembers] = useState<MemberSummary[]>([]);
  const [query, setQuery] = useState('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!session) return;
    void (async () => {
      try {
        setMembers((await session.api.members(await session.token())).members);
      } catch (e) {
        setError((e as Error).message);
      }
    })();
  }, [session]);

  const shown = members.filter((m) => m.displayName.toLowerCase().includes(query.trim().toLowerCase()));
  return (
    <Screen title={`Members (${members.length})`} onBack={() => router.back()}>
      <ErrorText error={error} />
      {members.length > 8 ? <Field label="Search" value={query} onChangeText={setQuery} autoCorrect={false} /> : null}
      {shown.map((m) => (
        <Pressable
          key={m.did}
          accessibilityRole="button"
          onPress={() => session && router.push(`/org/${orgParam(session.instance)}/member/${encodeURIComponent(m.did)}` as never)}
          style={{ paddingVertical: 12, borderBottomWidth: 0.5, borderColor: t.border }}
        >
          <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
            <Text style={{ color: t.fg, fontSize: 16 }}>
              {m.displayName}{m.did === me?.did ? '  (you)' : ''}
            </Text>
            {m.isOrgAdmin ? <Text style={{ color: t.muted, fontSize: 13 }}>admin</Text> : null}
          </View>
          <Text style={{ color: t.muted, fontSize: 12, marginTop: 2 }}>{shortDid(m.did)}</Text>
        </Pressable>
      ))}
    </Screen>
  );
}
