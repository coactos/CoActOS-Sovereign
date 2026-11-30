/**
 * A Space (P8): the container everything else lives in (D-11/D-18).
 *
 * A Space is a VTC. When a CoActOS organization hosts it, the Space is a **formal
 * circle** there and its `vtc_did` is the community's DID — so the Space's
 * **workspace** is that circle's scope on the instance (`?circleId=`). When the
 * device also knows the community on the stack, the roster and governance come from
 * the stack; the two views are the same Space, matched by DID.
 */
import { useCallback, useState } from 'react';
import { Text, View } from 'react-native';
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import type { CircleDetail } from '@coactos/client-core';
import { Body, Button, Card, ErrorText, Screen, SectionTitle, shortDid, useTheme } from '../../ui';
import { spaces, type Space, type SpaceDetail } from '../../spaces';
import { inDeviceShell } from '../../device-bridge';
import { orgParam } from '../../session';

/** label, path on the instance, and whether the section has its own Space scope. */
const SECTIONS: Array<[string, string, boolean]> = [
  ['Purpose', 'purpose', false],
  ['Chat', 'chats', false],
  ['Meetings', 'meetings', true],
  ['Decisions', 'decisions', true],
  ['Quick votes', 'votes', true],
  ['Tensions', 'tensions', true],
  ['Agreements', 'agreements', true],
  ['Teams & projects', 'groups', false],
  ['Roles', 'roles', true],
  ['Members', 'members', false],
  ['Rules', 'rules', true],
  ['Metrics', 'metrics', true],
];

export default function SpaceScreen() {
  const t = useTheme();
  const router = useRouter();
  const { uuid, org, circle } = useLocalSearchParams<{ uuid: string; org?: string; circle?: string }>();
  const [space, setSpace] = useState<Space | null>(null);
  const [stackDetail, setStackDetail] = useState<SpaceDetail | null>(null);
  const [circleDetail, setCircleDetail] = useState<CircleDetail | null>(null);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(() => {
    void (async () => {
      try {
        const found = (await spaces.list()).find((s) => s.uuid === uuid) ?? null;
        setSpace(found);
        if (found?.did) setStackDetail(await spaces.detail(found.did));
        if (circle && org && inDeviceShell()) {
          const { shellClient } = await import('../../shell-client');
          const c = shellClient();
          setCircleDetail(await c.client(org).circle(await c.accessToken(org), circle));
        }
      } catch (e) { setError((e as Error).message); }
    })();
  }, [uuid, org, circle]);
  useFocusEffect(reload);

  const name = circleDetail?.circle.name ?? space?.name ?? 'Space';
  const did = circleDetail?.circle.vtcDid ?? space?.did ?? null;
  const base = org ? `/org/${orgParam(org)}` : null;
  const host = (() => { if (!org) return ''; try { return new URL(org).host; } catch { return org; } })();

  return (
    <Screen title={name} onBack={() => router.back()}>
      <ErrorText error={error} />

      <Card>
        <Text style={{ color: t.fg, fontSize: 18, fontWeight: '600' }}>{name}</Text>
        {space?.myRole ?? space?.role ? <Text style={{ color: t.muted, fontSize: 13 }}>{space.myRole ?? space.role}</Text> : null}
        {did ? <Text selectable style={{ color: t.muted, fontSize: 11, marginTop: 4 }}>{shortDid(did)}</Text> : null}
        {circleDetail ? <Text style={{ color: t.muted, fontSize: 12, marginTop: 4 }}>Hosted by {host}</Text> : null}
      </Card>

      {stackDetail?.governance ? (
        <>
          <SectionTitle>Governance</SectionTitle>
          <Card>
            <Body muted>
              Decisions by {stackDetail.governance.adminThresholdM ?? '?'} of {stackDetail.governance.adminThresholdN ?? '?'} admins
              {stackDetail.governance.parentCommunityUuid ? ', inside a parent organization' : ''}.
            </Body>
          </Card>
        </>
      ) : null}

      {circleDetail?.members?.length ? (
        <>
          <SectionTitle>Members</SectionTitle>
          {circleDetail.members.map((m) => (
            <Card key={m.did || m.displayName}>
              <Text style={{ color: t.fg }}>{m.displayName}</Text>
              <Text style={{ color: t.muted, fontSize: 12 }}>{m.isAdmin ? 'admin' : 'member'}</Text>
            </Card>
          ))}
        </>
      ) : stackDetail?.members?.length ? (
        <>
          <SectionTitle>Members</SectionTitle>
          {stackDetail.members.map((m) => (
            <Card key={m.did ?? m.name}>
              <Text style={{ color: t.fg }}>{m.name}</Text>
              <Text style={{ color: t.muted, fontSize: 12 }}>
                {m.role}{m.status && m.status !== 'active' ? ` · ${m.status}` : ''}{m.personhoodAsserted ? ' · verified' : ''}
              </Text>
            </Card>
          ))}
        </>
      ) : null}

      {circleDetail?.children?.length ? (
        <>
          <SectionTitle>Inside this Space</SectionTitle>
          {circleDetail.children.map((c) => (
            <Card key={c.id}>
              <Text style={{ color: t.fg }}>{c.name}</Text>
              <Text style={{ color: t.muted, fontSize: 12 }}>{c.kind}{c.formality === 'formal' ? ' · a Space of its own' : ''}</Text>
            </Card>
          ))}
        </>
      ) : null}

      <SectionTitle>Workspace</SectionTitle>
      {base ? (
        <>
          <Body muted>
            Everything a Space does lives here, on {host}. The sections a Space owns open on the Space's own scope.
          </Body>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            {SECTIONS.map(([label, path, scoped]) => (
              <Button
                key={path}
                label={label}
                kind="secondary"
                onPress={() => router.push(
                  (base + '/' + path + (scoped && circle ? `?circleId=${encodeURIComponent(circle)}` : '')) as never,
                )}
              />
            ))}
          </View>
          {circle ? (
            <Button
              label="This Space on the server"
              kind="link"
              onPress={() => router.push(`${base}/group/${encodeURIComponent(circle)}` as never)}
            />
          ) : null}
        </>
      ) : (
        <Body muted>
          This Space is not hosted by an organization this device is signed in to, so its workspace cannot open here
          yet. Set up or join the organization that runs it.
        </Body>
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
