/** One team or project: members, roles, sub-groups, history, and admin actions. */
import { useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useOrg } from '../../../../org-context';
import { useLoad } from '../../../../use-load';
import { IS_WEB, orgParam } from '../../../../session';
import { getDevice } from '../../../../device';
import { Badge, Body, Button, Card, ErrorText, PersonPicker, Row, Screen, SectionTitle, shortDid, useTheme } from '../../../../ui';

const EVENT_TEXT: Record<string, string> = {
  created: 'created the group',
  updated: 'updated the details',
  archived: 'archived the group',
  member_added: 'added',
  member_removed: 'removed',
  admin_granted: 'made an admin:',
  admin_revoked: 'removed admin rights from',
  formalized: 'made the group formal',
};

export default function Group() {
  const t = useTheme();
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id: string }>();
  const { me } = useOrg();
  const { data, error, act, session } = useLoad(async (s, tok) => {
    const [detail, roles, members] = await Promise.all([s.api.circle(tok, id), s.api.roles(tok, { circleId: id }), s.api.members(tok)]);
    return { ...detail, roles: roles.roles, orgMembers: members.members };
  }, [id]);
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState(false);
  const base = session ? `/org/${orgParam(session.instance)}` : '';

  if (!data) return <Screen title="Group" onBack={() => router.back()}><ErrorText error={error} /></Screen>;
  const { circle, members, children, history, roles, can } = data;
  const live = !circle.archived;
  const canFormalize = circle.formality === 'informal' && can['group.formalize'] && live;
  const notInGroup = data.orgMembers.filter((m) => !members.some((x) => x.did === m.did));
  const isSpace = circle.formality === 'formal' && circle.parentId === null;
  const kindLabel = isSpace ? 'Space' : circle.kind === 'team' ? 'Team' : 'Project';

  const formalize = async () => {
    setBusy(true);
    await act(async () => (await getDevice()).client.formalizeGroup(session!.instance, id));
    setBusy(false);
  };

  return (
    <Screen title={circle.name} onBack={() => router.back()}>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', marginBottom: 12 }}>
        <Badge label={circle.kind === 'team' ? 'Team' : 'Project'} />
        <Badge label={circle.formality === 'formal' ? 'Formal' : 'Informal'} tone={circle.formality === 'formal' ? 'accent' : 'muted'} />
        {circle.kind === 'project' ? <Badge label={circle.status.replace('_', ' ')} /> : null}
        {circle.archived ? <Badge label="Archived" tone="danger" /> : null}
      </View>
      {circle.description ? <Body>{circle.description}</Body> : null}
      {circle.formality === 'formal' ? (
        <Card>
          <Text style={{ color: t.fg, fontWeight: '600' }}>{isSpace ? 'Space ID' : circle.kind === 'project' ? 'Project Info' : 'Team Info'}</Text>
          <Text style={{ color: t.muted, fontSize: 13, marginTop: 2 }}>
            Its own verifiable community since {new Date(circle.formalizedAt!).toLocaleDateString()}. Every member holds their
            membership from it, and that can be checked at any time.
          </Text>
          {isSpace ? (
            <Text style={{ color: t.muted, fontSize: 12, marginTop: 6 }} selectable>{shortDid(circle.vtcDid!)}</Text>
          ) : (
            <View style={{ marginTop: 6 }}>
              <Text style={{ color: t.muted, fontSize: 12, fontWeight: '600' }}>{circle.kind === 'project' ? 'Project ID' : 'Team ID'}</Text>
              <Text style={{ color: t.muted, fontSize: 12 }} selectable>{shortDid(circle.vtcDid!)}</Text>
            </View>
          )}
        </Card>
      ) : null}
      {can['group.create'] && live ? (
        <Button label={isSpace ? 'Create a Project or Team' : 'Add a Team or Project inside'} kind="secondary"
          onPress={() => router.push(`${base}/new-group?parentId=${id}` as never)} />
      ) : null}
      <ErrorText error={error} />

      <SectionTitle>Members ({members.length})</SectionTitle>
      {can['group.members'] && live ? (
        adding ? (
          <View style={{ marginBottom: 12 }}>
            <PersonPicker people={notInGroup} emptyText="Everyone in the organization is already in this group."
              onPick={(did) => void act((s, tok) => s.api.addCircleMember(tok, id, did)).then(() => setAdding(false))} />
            <Button label="Done" kind="link" onPress={() => setAdding(false)} />
          </View>
        ) : (
          <Button label="Add a member" kind="secondary" onPress={() => setAdding(true)} />
        )
      ) : null}
      {members.map((m) => (
        <Card key={m.did}>
          <Text style={{ color: t.fg, fontSize: 16, fontWeight: '600' }}>{m.displayName}{m.did === me?.did ? '  (you)' : ''}{m.isAdmin ? '  · admin' : ''}</Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginTop: 8 }}>
            {m.did === me?.did ? (
              circle.youAreMember && live
                ? <Button label={`Leave this ${kindLabel}`} kind="link" onPress={() => void act((s, tok) => s.api.removeCircleMember(tok, id, me!.did)).then((ok) => ok && router.back())} />
                : null
            ) : (
              <>
                {can['group.admins'] ? <Button label={m.isAdmin ? 'Remove admin' : 'Make admin'} kind="link" onPress={() => void act((s, tok) => s.api.setCircleAdmin(tok, id, m.did, !m.isAdmin))} /> : null}
                {can['group.members'] ? <Button label="Remove" kind="link" onPress={() => void act((s, tok) => s.api.removeCircleMember(tok, id, m.did))} /> : null}
              </>
            )}
          </View>
        </Card>
      ))}

      <SectionTitle>Workboards</SectionTitle>
      {circle.youAreMember ? (
        <Button label="Open workboards" onPress={() => router.push(`${base}/workboards?circleId=${id}` as never)} />
      ) : (
        <Body muted>Join this {circle.kind} to work its boards.</Body>
      )}

      <SectionTitle>Decide together</SectionTitle>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 16 }}>
        {circle.youAreMember ? (
          <Button label="Group chat" kind="link" onPress={() => void act(async (s, tok) => {
            const c = (await s.api.conversations(tok)).conversations.find((x) => x.circleId === id);
            if (c) router.push(`${base}/chat/${c.id}` as never);
          })} />
        ) : null}
        <Button label="Meetings" kind="link" onPress={() => router.push(`${base}/meetings?circleId=${id}` as never)} />
        <Button label="Decisions" kind="link" onPress={() => router.push(`${base}/decisions?circleId=${id}` as never)} />
        <Button label="Quick votes" kind="link" onPress={() => router.push(`${base}/votes?circleId=${id}` as never)} />
        <Button label="Tensions" kind="link" onPress={() => router.push(`${base}/tensions?circleId=${id}` as never)} />
        <Button label="Agreements" kind="link" onPress={() => router.push(`${base}/agreements?circleId=${id}` as never)} />
        <Button label="Metrics" kind="link" onPress={() => router.push(`${base}/metrics?circleId=${id}` as never)} />
      </View>

      <SectionTitle>Roles</SectionTitle>
      {can['role.define'] && live ? (
        <Button label="Define a role" kind="secondary" onPress={() => router.push(`${base}/new-role?circleId=${id}` as never)} />
      ) : null}
      {roles.length === 0 ? <Body muted>No roles defined yet.</Body> : null}
      {roles.map((r) => (
        <Row key={r.id} title={r.name} subtitle={r.holders.length ? r.holders.map((h) => h.displayName).join(', ') : 'Nobody holds this role yet'}
          onPress={() => router.push(`${base}/role/${r.id}` as never)} />
      ))}

      {children.length ? (
        <>
          <SectionTitle>Inside this {kindLabel.toLowerCase()}</SectionTitle>
          {children.map((c) => (
            <Row key={c.id} title={c.name} subtitle={`${c.kind === 'team' ? 'Team' : 'Project'} · ${c.formality}`}
              onPress={() => router.push(`${base}/group/${c.id}` as never)} />
          ))}
        </>
      ) : null}

      {canFormalize ? (
        <Card>
          <Text style={{ color: t.fg, fontWeight: '600' }}>Make this {kindLabel.toLowerCase()} formal</Text>
          <Body muted style={{ marginTop: 4 }}>
            It becomes its own verifiable community within the organization, and every member receives their membership
            from it. You sign this with your identity; it can’t be undone.
          </Body>
          {IS_WEB
            ? <Body muted style={{ marginBottom: 0 }}>Open this in the CoActOS app on your phone to do this.</Body>
            : <Button label="Make formal" onPress={formalize} busy={busy} />}
        </Card>
      ) : null}

      {can['rules.edit'] || (can['group.edit'] && live) ? (
        <>
          <SectionTitle>Admin</SectionTitle>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12 }}>
            <Button label={`Rules for this ${kindLabel}`} kind="link" onPress={() => router.push(`${base}/rules?group=${id}` as never)} />
            {can['group.edit'] && live ? <Button label={`Archive this ${kindLabel}`} kind="link" onPress={() => void act((s, tok) => s.api.archiveCircle(tok, id))} /> : null}
          </View>
        </>
      ) : (
        <Button label={`How this ${kindLabel.toLowerCase()} decides who does what`} kind="link" onPress={() => router.push(`${base}/rules?group=${id}` as never)} />
      )}

      <SectionTitle>History</SectionTitle>
      {history.map((h, i) => (
        <Text key={i} style={{ color: t.muted, fontSize: 13, marginBottom: 6 }}>
          {new Date(h.at).toLocaleString()} · {h.actor ?? 'Someone'} {EVENT_TEXT[h.kind] ?? h.kind}
          {typeof h.detail.name === 'string' && h.kind !== 'created' ? ` ${h.detail.name}` : ''}
        </Text>
      ))}
    </Screen>
  );
}
