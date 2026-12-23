/** The organization's directory: everyone in it, open to its members. */
import { useEffect, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import type { MemberSummary } from '@coactos/client-core';
import { useOrg } from '../../../org-context';
import { orgParam } from '../../../session';
import { Body, ErrorText, Field, Screen, shortDid, useTheme } from '../../../ui';

/** Members have no picture in CoActOS, so the directory shows their initials. */
const initials = (name: string) => name.trim().split(/\s+/).slice(0, 2).map((w) => [...w][0]?.toUpperCase() ?? '').join('');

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

  const shown = members.filter((m) => [m.displayName, m.profile?.label, ...(m.skills ?? []).map((s) => s.name)].some((v) => v?.toLowerCase().includes(query.trim().toLowerCase())));
  return (
    <Screen title={`Members (${members.length})`} onBack={() => router.back()}>
      <ErrorText error={error} />
      {me ? <Body muted>Everyone in {me.org.name}. You see the profile and skills each person chose to show here. Which Spaces they are in is not shown.</Body> : null}
      {members.length > 8 ? <Field label="Search by name, profile or skill" value={query} onChangeText={setQuery} autoCorrect={false} /> : null}
      {shown.map((m) => (
        <Pressable
          key={m.did}
          accessibilityRole="button"
          onPress={() => session && router.push(`/org/${orgParam(session.instance)}/member/${encodeURIComponent(m.did)}` as never)}
          style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 12, borderBottomWidth: 0.5, borderColor: t.border }}
        >
          <View style={{ width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center', backgroundColor: t.card, borderWidth: 1, borderColor: t.border }}>
            <Text style={{ color: t.accent, fontWeight: '700' }}>{initials(m.displayName)}</Text>
          </View>
          <View style={{ flex: 1 }}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
            <Text style={{ color: t.fg, fontSize: 16 }}>
              {m.displayName}{m.did === me?.did ? '  (you)' : ''}
            </Text>
            {m.isOrgAdmin ? <Text style={{ color: t.muted, fontSize: 13 }}>admin</Text> : null}
          </View>
          {m.profile ? <Text style={{ color: t.muted, fontSize: 13, marginTop: 2 }}>{m.profile.label}{m.profile.purpose ? ` · ${m.profile.purpose}` : ''}</Text> : null}
          {m.skills?.length ? <Text style={{ color: t.muted, fontSize: 13, marginTop: 2 }} numberOfLines={1}>{m.skills.map((s) => s.name).join(', ')}</Text> : null}
          <Text style={{ color: t.muted, fontSize: 12, marginTop: 2 }}>{shortDid(m.did)}</Text>
          </View>
        </Pressable>
      ))}
    </Screen>
  );
}
