/** Every role in the organization, grouped by team/project. */
import { Fragment } from 'react';
import { Pressable, Text } from 'react-native';
import { useRouter } from 'expo-router';
import { useOrg } from '../../../org-context';
import { useLoad } from '../../../use-load';
import { orgParam } from '../../../session';
import { Body, Button, ErrorText, Screen, SectionTitle, useTheme } from '../../../ui';

export default function Roles() {
  const t = useTheme();
  const router = useRouter();
  const { me } = useOrg();
  const { data, error, session } = useLoad((s, tok) => s.api.roles(tok), []);
  const base = session ? `/org/${orgParam(session.instance)}` : '';
  const roles = data?.roles ?? [];
  const groups = [...new Set(roles.map((r) => r.circleName ?? ''))];

  return (
    <Screen title="Roles" onBack={() => router.back()}>
      <ErrorText error={error} />
      {me?.can['role.define'] ? <Button label="Define an organization-wide role" kind="secondary" onPress={() => router.push(`${base}/new-role` as never)} /> : null}
      {data && !roles.length ? <Body muted>No roles yet. Define them inside a team or project.</Body> : null}
      {groups.map((g) => (
        <Fragment key={g || 'org'}>
          <SectionTitle>{g || 'Organization-wide'}</SectionTitle>
          {roles.filter((r) => (r.circleName ?? '') === g).map((r) => (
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
