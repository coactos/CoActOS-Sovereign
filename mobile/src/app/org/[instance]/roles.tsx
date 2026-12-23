/**
 * Roles. With `?circleId=` those of one Space, team or project; without it every
 * role the person can see, grouped by where it belongs.
 */
import { Fragment } from 'react';
import { Pressable, Text } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useOrg } from '../../../org-context';
import { useLoad } from '../../../use-load';
import { orgParam } from '../../../session';
import { circleNoun, groupRoles } from '../../../role-list';
import { Body, Button, ErrorText, Screen, SectionTitle, useTheme } from '../../../ui';

export default function Roles() {
  const t = useTheme();
  const router = useRouter();
  const { me } = useOrg();
  const { circleId } = useLocalSearchParams<{ circleId?: string }>();
  const { data, error, session } = useLoad(async (s, tok) => {
    const [list, all, here] = await Promise.all([
      s.api.roles(tok, circleId ? { circleId } : {}),
      circleId ? Promise.resolve({ circles: [] }) : s.api.circles(tok),
      circleId ? s.api.circle(tok, circleId) : Promise.resolve(null),
    ]);
    return { ...list, circles: all.circles, here };
  }, [circleId]);
  const base = session ? `/org/${orgParam(session.instance)}` : '';
  const roles = data?.roles ?? [];
  const here = data?.here ?? null;
  // Inside a Space, the Space's own rules say who may define its roles.
  const canDefine = circleId ? Boolean(here?.can['role.define']) && !here?.circle.archived : me?.can['role.define'];
  const groups = groupRoles(roles, data?.circles ?? []);

  return (
    <Screen title={here ? `Roles · ${here.circle.name}` : 'Roles'} onBack={() => router.back()}>
      <ErrorText error={error} />
      {canDefine ? (
        <Button label={here ? `Define a role in this ${circleNoun(here.circle)}` : 'Define an organization-wide role'} kind="secondary"
          onPress={() => router.push(`${base}/new-role${circleId ? `?circleId=${encodeURIComponent(circleId)}` : ''}` as never)} />
      ) : null}
      {data && !roles.length ? <Body muted>No roles yet{here ? '' : '. To define one for a Space, team or project, open Roles from there'}.</Body> : null}
      {groups.map((g) => (
        <Fragment key={g.id ?? 'org'}>
          {here ? null : <SectionTitle>{g.label}</SectionTitle>}
          {g.roles.map((r) => (
            <Pressable key={r.id} accessibilityRole="button" onPress={() => router.push(`${base}/role/${r.id}` as never)}
              style={{ paddingVertical: 10, borderBottomWidth: 0.5, borderColor: t.border }}>
              <Text style={{ color: t.fg, fontSize: 16 }}>{r.name}</Text>
              <Text style={{ color: t.muted, fontSize: 13 }}>{r.holders.length ? r.holders.map((h) => h.displayName).join(', ') : 'Open'}</Text>
            </Pressable>
          ))}
        </Fragment>
      ))}
    </Screen>
  );
}
