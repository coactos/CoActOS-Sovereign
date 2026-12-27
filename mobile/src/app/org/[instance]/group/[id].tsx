/** One team or project: members, roles, sub-groups, history, and admin actions. */
import { Fragment, useState, type ReactNode } from 'react';
import { Pressable, Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import * as Clipboard from 'expo-clipboard';
import { useOrg } from '../../../../org-context';
import { circleNoun } from '../../../../role-list';
import { useLoad } from '../../../../use-load';
import { IS_WEB, orgParam } from '../../../../session';
import { getDevice } from '../../../../device';
import { countMembers, SPACE_MODULES, type SpaceModule } from '@coactos/client-core';
import { Actions, ago, Badge, Body, Button, Card, CardTitle, ErrorText, IconButton, ModuleRow, PersonPicker, Row, Screen, SectionTitle, shortDid, Tiles, useTheme } from '../../../../ui';
import { Avatar } from '../../../../avatar';
import { AgreementsIcon, AssetsIcon, BoardIcon, ChatIcon, DecisionsIcon, DocumentIcon, FinancesIcon, LinkIcon, MeetingsIcon, MetricsIcon, PurposeIcon, RolesIcon, SkillsIcon, TensionsIcon, VotesIcon } from '../../../../icons';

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

/** One function a Space (or team/project) opens, as a tappable icon tile. */
type Icon = (props: { color: string; size?: number }) => ReactNode;

/** The Space's functions, grouped and shown as icon tiles when their module is on. */
const SECTIONS: Record<'Productivity' | 'Governance', Array<{ key: SpaceModule; label: string; path: string; icon: Icon }>> = {
  Productivity: [
    { key: 'chats', label: 'Chat', path: 'chats', icon: ChatIcon },
    { key: 'meetings', label: 'Meetings', path: 'meetings', icon: MeetingsIcon },
    { key: 'votes', label: 'Quick votes', path: 'votes', icon: VotesIcon },
    { key: 'metrics', label: 'Metrics', path: 'metrics', icon: MetricsIcon },
    { key: 'skills', label: 'Skills', path: 'skills', icon: SkillsIcon },
    { key: 'assets', label: 'Assets', path: 'assets', icon: AssetsIcon },
    { key: 'documents', label: 'Documents', path: 'documents', icon: DocumentIcon },
    { key: 'workboards', label: 'Workboards', path: 'workboards', icon: BoardIcon },
    { key: 'finances', label: 'Finances', path: 'finances', icon: FinancesIcon },
    { key: 'roles', label: 'Roles', path: 'roles', icon: RolesIcon },
  ],
  Governance: [
    { key: 'purpose', label: 'Purpose', path: 'purpose', icon: PurposeIcon },
    { key: 'tensions', label: 'Tensions', path: 'tensions', icon: TensionsIcon },
    { key: 'decisions', label: 'Decisions', path: 'decisions', icon: DecisionsIcon },
    { key: 'decisions', label: 'Decision Log', path: 'decision-log', icon: BoardIcon },
    { key: 'agreements', label: 'Agreements', path: 'agreements', icon: AgreementsIcon },
  ],
};

export default function Group() {
  const t = useTheme();
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id: string }>();
  const { me } = useOrg();
  const { data, error, act, session } = useLoad(async (s, tok) => {
    const detail = await s.api.circle(tok, id);
    // Someone outside the group gets its basic summary only; its modules are for its members.
    if (!detail.circle.canAccess) return { ...detail, orgMembers: [], enabled: new Set<SpaceModule>() };
    const [members, mods] = await Promise.all([s.api.members(tok), s.api.spaceModules(tok, id)]);
    return { ...detail, orgMembers: members.members, enabled: new Set(mods.modules.filter((x) => x.enabled).map((x) => x.module)) };
  }, [id]);
  const [adding, setAdding] = useState(false);
  const [managing, setManaging] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [showModules, setShowModules] = useState(false);
  const [expandDid, setExpandDid] = useState(false);
  const [copied, setCopied] = useState(false);
  const base = session ? `/org/${orgParam(session.instance)}` : '';

  if (!data) return <Screen title="Group" onBack={() => router.back()}><ErrorText error={error} /></Screen>;
  const { circle, members, children, history, can, enabled } = data;
  const live = !circle.archived;
  const canFormalize = circle.formality === 'informal' && can['group.formalize'] && live;
  const notInGroup = data.orgMembers.filter((m) => !members.some((x) => x.did === m.did));
  const isSpace = circle.formality === 'formal' && circle.parentId === null;
  const isSpaceDraft = circle.formality === 'informal' && circle.parentId === null;
  const kindLabel = circle.parentId === null ? 'Space' : circle.kind === 'team' ? 'Team' : 'Project';
  const noun = circleNoun(circle);

  if (!circle.canAccess) {
    return (
      <Screen title={circle.name} onBack={() => router.back()}>
        <ErrorText error={error} />
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', marginBottom: 12 }}><Badge label={kindLabel} /></View>
        {circle.description ? <Body>{circle.description}</Body> : null}
        <Body muted>You are not a member of this {noun}, so what happens in it is not shown here. One of its admins can add you.</Body>
      </Screen>
    );
  }

  const formalize = async () => {
    setBusy(true);
    await act(async () => (await getDevice()).client.formalizeGroup(session!.instance, id));
    setBusy(false);
  };

  return (
    <Screen title={circle.name} onBack={() => router.back()}>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', marginBottom: 12 }}>
        <Badge label={kindLabel} />
        {!isSpace ? <Badge label={circle.formality === 'formal' ? 'Formal' : 'Informal'} tone={circle.formality === 'formal' ? 'accent' : 'muted'} /> : null}
        {circle.kind === 'project' && !isSpace ? <Badge label={circle.status[0].toUpperCase() + circle.status.slice(1).replace('_', ' ')} /> : null}
        {circle.archived ? <Badge label="Archived" tone="danger" /> : null}
      </View>
      {circle.description ? <Body>{circle.description}</Body> : null}
      {can['group.create'] && live && enabled.has('groups') ? (
        <Button label={circle.parentId === null ? 'Create a Project or Team' : 'Add a Team or Project inside'} kind="secondary"
          onPress={() => router.push(`${base}/new-group?parentId=${id}` as never)} />
      ) : null}
      <ErrorText error={error} />

      {(Object.keys(SECTIONS) as Array<'Productivity' | 'Governance'>).map((group) => {
        const items = SECTIONS[group].filter((s) => enabled.has(s.key));
        if (!items.length) return null;
        return (
          <Fragment key={group}>
            <SectionTitle>{group}</SectionTitle>
            <Tiles items={items.map(({ key, label, path, icon }) => ({
              key: path, label, icon,
              onPress: () => {
                if (key === 'chats') {
                  void act(async (s, tok) => {
                    const c = (await s.api.conversations(tok)).conversations.find((x) => x.circleId === id);
                    if (c) router.push(`${base}/chat/${c.id}` as never);
                  });
                  return;
                }
                router.push(`${base}/${path}?circleId=${id}` as never);
              },
            }))} />
          </Fragment>
        );
      })}

      {enabled.has('members') ? (
        <>
          <SectionTitle>Members ({countMembers(members)})</SectionTitle>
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
          ) : me?.isOrgAdmin && !circle.youAreAdmin && live ? (
            <Body muted>{circle.youAreMember ? `Being an organization admin doesn’t let you add or remove people here. The ${noun} admins do that.` : `You are not in this ${noun}. Its own admins decide who is in it, who else is an admin and who has which role. Ask one of them to add you.`}</Body>
          ) : null}
          <Card>
            {members.map((m) => (
              <View key={m.did} style={{ paddingVertical: 6 }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                  <Avatar did={m.did} name={m.displayName} size={40} />
                  <Text style={{ flex: 1, color: t.fg, fontSize: 16, fontWeight: '600' }}>{m.displayName}{m.did === me?.did ? ' (you)' : ''}</Text>
                  {m.isAdmin ? <Badge label="Admin" tone="accent" /> : m.agent ? <Badge label="AI agent" tone="accent" /> : null}
                  {live && (m.did === me?.did ? circle.youAreMember : can['group.admins'] || can['group.members']) ? (
                    <IconButton label={`Options for ${m.displayName}`} bordered={false} icon={<Text style={{ color: t.muted, fontSize: 20, lineHeight: 22 }}>⋯</Text>} onPress={() => setManaging(managing === m.did ? null : m.did)} />
                  ) : null}
                </View>
                {managing === m.did ? (
                  <Actions>
                    {m.did === me?.did
                      ? <Button label={`Leave this ${kindLabel}`} kind="danger" onPress={() => void act((s, tok) => s.api.removeCircleMember(tok, id, me!.did)).then((ok) => ok && router.back())} />
                      : (
                        <>
                          {can['group.admins'] && !m.agent ? <Button label={m.isAdmin ? 'Remove as admin' : 'Make admin'} kind="link" onPress={() => void act((s, tok) => s.api.setCircleAdmin(tok, id, m.did, !m.isAdmin))} /> : null}
                          {can['group.members'] ? <Button label="Remove from here" kind="danger" onPress={() => void act((s, tok) => s.api.removeCircleMember(tok, id, m.did))} /> : null}
                        </>
                      )}
                  </Actions>
                ) : null}
              </View>
            ))}
          </Card>
        </>
      ) : null}

      {enabled.has('groups') && children.length ? (
        <>
          <SectionTitle>Inside this {noun}</SectionTitle>
          {children.map((c) => (
            <Row key={c.id} title={c.name} subtitle={`${c.kind === 'team' ? 'Team' : 'Project'} · ${c.formality}`}
              onPress={() => router.push(`${base}/group/${c.id}` as never)} />
          ))}
        </>
      ) : null}

      {canFormalize ? (
        <Card>
          <Text style={{ color: t.fg, fontWeight: '600' }}>{isSpaceDraft ? 'Claim this Space' : `Make this ${noun} formal`}</Text>
          <Body muted style={{ marginTop: 4 }}>
            It becomes its own verifiable community within the organization, and every member receives their membership
            from it. You sign this with your identity; it can’t be undone.
          </Body>
          {IS_WEB
            ? <Body muted style={{ marginBottom: 0 }}>Open this in the CoActOS app on your phone to do this.</Body>
            : <Button label={isSpaceDraft ? 'Claim Space' : 'Make formal'} onPress={formalize} busy={busy} />}
        </Card>
      ) : null}

      {can['rules.edit'] || (can['group.edit'] && live) ? (
        <>
          <SectionTitle>Admin</SectionTitle>
          <Actions>
            <Button label={`Rules for this ${kindLabel}`} kind="link" onPress={() => router.push(`${base}/rules?group=${id}` as never)} />
            {can['group.edit'] && live ? <Button label={`Archive this ${kindLabel}`} kind="link" onPress={() => void act((s, tok) => s.api.archiveCircle(tok, id))} /> : null}
            {can['group.edit'] && live ? <Button label="Space Modules" kind="link" onPress={() => setShowModules((v) => !v)} /> : null}
          </Actions>
          {showModules && can['group.edit'] ? (
            <Card>
              <Body muted>Which functions this {noun} offers. Turning one off hides it; who can do what still follows its rules.</Body>
              {SPACE_MODULES.map((m) => (
                <ModuleRow key={m.key} label={m.label} description={m.description} checked={enabled.has(m.key)}
                  onChange={(on) => void act((s, tok) => s.api.setSpaceModules(tok, id, SPACE_MODULES.map((x) => ({ module: x.key, enabled: x.key === m.key ? on : enabled.has(x.key) }))))} />
              ))}
            </Card>
          ) : null}
        </>
      ) : (
        <Button label={`How this ${noun} decides who does what`} kind="link" onPress={() => router.push(`${base}/rules?group=${id}` as never)} />
      )}

      {circle.formality === 'formal' ? (
        <Card>
          <CardTitle>{isSpace ? 'Space ID' : circle.kind === 'project' ? 'Project ID' : 'Team ID'}</CardTitle>
          <Text style={{ color: t.muted, fontSize: 14, marginTop: 2 }}>
            Its own verifiable community since {new Date(circle.formalizedAt!).toLocaleDateString()}. Every member holds their
            membership from it, and that can be checked at any time.
          </Text>
          <Pressable onPress={() => setExpandDid((v) => !v)} accessibilityRole="button" accessibilityLabel="Show the full ID">
            <Text style={{ color: t.muted, fontSize: 14, marginTop: 4 }} selectable>{expandDid ? circle.vtcDid : shortDid(circle.vtcDid!)}</Text>
            <Text style={{ color: t.accent, fontSize: 14, marginTop: 4 }}>{expandDid ? 'Tap to collapse' : 'Tap to show the full ID'}</Text>
          </Pressable>
          {expandDid ? (
            <Button label={copied ? 'Copied' : 'Copy the ID'} icon={<LinkIcon color={t.accent} size={16} />} kind="link"
              onPress={() => { void Clipboard.setStringAsync(circle.vtcDid!); setCopied(true); }} />
          ) : null}
          {circle.youAreMember && me?.adminRule ? <Button label="Membership record" kind="link" onPress={() => router.push(`${base}/membership-record?group=${id}` as never)} /> : null}
        </Card>
      ) : null}
      <SectionTitle>History</SectionTitle>
      <Card>
        {history.map((h, i) => (
          <Text key={i} style={{ color: t.muted, fontSize: 15, lineHeight: 21, marginBottom: 6 }}>
            {h.actor ?? 'Someone'} {EVENT_TEXT[h.kind] ?? h.kind}{typeof h.detail.name === 'string' && h.kind !== 'created' ? ` ${h.detail.name}` : ''}, {ago(h.at)}
          </Text>
        ))}
      </Card>
    </Screen>
  );
}
