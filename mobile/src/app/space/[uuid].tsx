/**
 * A Space (P8): the container everything else lives in (D-11).
 *
 * Its header, roster and governance come from the **stack** — they are the Space's
 * own facts. Its **workspace** (chat, meetings, decisions, votes, agreements, teams
 * & projects, roles, rules …) is served by the organization that runs the Space, so
 * the sections open there. Petitions and invitations stay in the Lobby, where the
 * Space list and the join flow live.
 */
import { useCallback, useState } from 'react';
import { Text, View } from 'react-native';
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { Body, Button, Card, ErrorText, SectionTitle, Screen, shortDid, useTheme } from '../../ui';
import { spaces, type Space, type SpaceDetail } from '../../spaces';
import { instances } from '../../shell-client';
import { orgParam } from '../../session';

/** The workspace sections — the tooling that used to sit at the organization level. */
const SECTIONS: Array<[string, string]> = [
  ['Purpose', 'purpose'],
  ['Chat', 'chats'],
  ['Meetings', 'meetings'],
  ['Decisions', 'decisions'],
  ['Quick votes', 'votes'],
  ['Tensions', 'tensions'],
  ['Agreements', 'agreements'],
  ['Teams & projects', 'groups'],
  ['Roles', 'roles'],
  ['Members', 'members'],
  ['Rules', 'rules'],
  ['Metrics', 'metrics'],
];

export default function SpaceScreen() {
  const t = useTheme();
  const router = useRouter();
  const { uuid } = useLocalSearchParams<{ uuid: string }>();
  const [space, setSpace] = useState<Space | null>(null);
  const [detail, setDetail] = useState<SpaceDetail | null>(null);
  const [orgs, setOrgs] = useState<Array<{ url: string; orgName: string }>>([]);
  const [org, setOrg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(() => {
    void (async () => {
      try {
        const found = (await spaces.list()).find((s) => s.uuid === uuid) ?? null;
        setSpace(found);
        if (found?.did) setDetail(await spaces.detail(found.did));
        const joined = instances.list().map((o) => ({ url: o.url, orgName: o.orgName }));
        setOrgs(joined);
        setOrg((prev) => prev ?? joined[0]?.url ?? null);
      } catch (e) { setError((e as Error).message); }
    })();
  }, [uuid]);
  useFocusEffect(reload);

  const base = org ? `/org/${orgParam(org)}` : null;

  return (
    <Screen title={space?.name ?? 'Space'} onBack={() => router.back()}>
      <ErrorText error={error} />

      {space ? (
        <Card>
          <Text style={{ color: t.fg, fontSize: 18, fontWeight: '600' }}>{space.name}</Text>
          {space.myRole ?? space.role ? <Text style={{ color: t.muted, fontSize: 13 }}>{space.myRole ?? space.role}</Text> : null}
          {space.did ? <Text selectable style={{ color: t.muted, fontSize: 11, marginTop: 4 }}>{shortDid(space.did)}</Text> : null}
        </Card>
      ) : <Body muted>This Space is not on this device.</Body>}

      {detail?.governance ? (
        <>
          <SectionTitle>Governance</SectionTitle>
          <Card>
            <Body muted>
              Decisions by {detail.governance.adminThresholdM ?? '?'} of {detail.governance.adminThresholdN ?? '?'} admins
              {detail.governance.parentCommunityUuid ? ', inside a parent organization' : ''}.
            </Body>
            {detail.governance.allowedClaimTypes?.length
              ? <Body muted>It may issue: {detail.governance.allowedClaimTypes.join(', ')}.</Body>
              : null}
          </Card>
        </>
      ) : null}

      {detail?.members?.length ? (
        <>
          <SectionTitle>Members</SectionTitle>
          {detail.members.map((m) => (
            <Card key={m.did ?? m.name}>
              <Text style={{ color: t.fg }}>{m.name}</Text>
              <Text style={{ color: t.muted, fontSize: 12 }}>
                {m.role}
                {m.status && m.status !== 'active' ? ` · ${m.status}` : ''}
                {m.personhoodAsserted ? ' · verified' : ''}
              </Text>
            </Card>
          ))}
        </>
      ) : null}

      <SectionTitle>Workspace</SectionTitle>
      <Body muted>
        Everything a Space does lives here, inside the Space. Its workspace is served by the organization that runs it.
      </Body>
      {orgs.length === 0 ? (
        <Body muted>
          This device is not signed in to the organization that runs this Space. Set it up or join it, and the
          workspace opens from here.
        </Body>
      ) : (
        <>
          {orgs.length > 1 ? (
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 8 }}>
              {orgs.map((o) => (
                <Button key={o.url} label={o.orgName} kind={o.url === org ? 'primary' : 'secondary'} onPress={() => setOrg(o.url)} />
              ))}
            </View>
          ) : null}
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            {SECTIONS.map(([label, path]) => (
              <Button
                key={path}
                label={label}
                kind="secondary"
                disabled={!base}
                onPress={() => router.push(`${base}/${path}` as never)}
              />
            ))}
          </View>
          <Body muted style={{ fontSize: 12, marginTop: 8 }}>
            Opened on {orgs.length > 1 ? 'the organization you picked' : orgs[0].orgName}.
          </Body>
        </>
      )}

      <SectionTitle>Invitations &amp; joining</SectionTitle>
      <Body muted>
        Inviting people, and deciding the petitions of people who ask to join, happen in the Lobby — that is where your
        Space list lives.
      </Body>
      <Button label="Back to the Lobby" kind="link" onPress={() => router.replace('/spaces')} />
    </Screen>
  );
}
