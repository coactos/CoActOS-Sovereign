/**
 * Governance rules: who may do what. Without `?group=` the organization's
 * rules; with it, one group's (its own overrides plus what it inherits).
 */
import { useState } from 'react';
import { Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { fromSimpleRule, toSimpleRule, type GovernanceView, type SimpleRule } from '@coactos/client-core';
import { useOrg } from '../../../org-context';
import { orgParam } from '../../../session';
import { useLoad } from '../../../use-load';
import { Actions, Badge, Body, Button, Card, Checkbox, ErrorText, Screen, SectionTitle, Segmented, useTheme } from '../../../ui';

type Rule = GovernanceView['rules'][number];

export default function Rules() {
  const t = useTheme();
  const router = useRouter();
  const { group, circleId } = useLocalSearchParams<{ group?: string; circleId?: string }>();
  // `circleId` is the scope name the rest of the app uses; `group` is the older alias.
  const groupId = circleId || group || null;
  const { me } = useOrg();
  const { data, error, act, session } = useLoad((s, tok) => s.api.governance(tok, groupId), [groupId]);
  const [editing, setEditing] = useState<string | null>(null);

  if (!data) return <Screen title="Rules" onBack={() => router.back()}><ErrorText error={error} /></Screen>;
  const noun = data.noun ?? 'group';
  const orgName = me?.org.name ?? 'the organization';

  return (
    <Screen title={data.group ? `Rules · ${data.group.name}` : 'Rules'} onBack={() => router.back()}>
      <Body muted>
        {data.group
          ? `Who may do what in ${data.group.name} and the groups inside it. Anything this ${noun} doesn’t set comes from ${noun === 'Space' ? orgName : `the one above it, or from ${orgName}`}.`
          : `Who may do what in ${orgName}. Each Space, team and project can set its own rule for most of these; theirs applies inside it.`}
      </Body>
      <ErrorText error={error} />

      {data.rules.filter((r) => !data.group || r.inGroup).map((r) => (
        <Card key={r.action}>
          <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap' }}>
            <Text style={{ color: t.fg, fontSize: 16, fontWeight: '600', marginRight: 8 }}>{r.label}</Text>
            <Badge label={r.allowedForYou ? 'You can' : !data.group && r.inGroup ? 'Depends on the Space' : 'You can’t'} tone={r.allowedForYou ? 'ok' : 'muted'} />
          </View>
          <Text style={{ color: t.muted, fontSize: 14, marginTop: 2 }}>{r.description}</Text>
          <Text style={{ color: t.fg, fontSize: 15, marginTop: 8 }}>{r.summary}</Text>
          <Text style={{ color: t.muted, fontSize: 14, marginTop: 2 }}>{sourceText(r, Boolean(data.group), noun)}</Text>

          {editing === r.action ? (
            <RuleEditor
              rule={r}
              roles={data.roles}
              atOrg={!data.group}
              noun={noun}
              onCancel={() => setEditing(null)}
              onSave={(condition) => void act((s, tok) => s.api.setRule(tok, groupId, r.action, condition)).then((ok) => ok && setEditing(null))}
            />
          ) : !(data.group && r.orgOnly) && ((r.canSet ?? data.canEdit) || (r.setHere && r.canReset)) ? (
            <Actions>
              {(r.canSet ?? data.canEdit) ? <Button label="Change" kind="link" onPress={() => setEditing(r.action)} /> : null}
              {r.setHere && (r.canReset ?? data.canEdit) ? (
                <Button label={data.group ? 'Use the inherited rule' : 'Use the default'} kind="link"
                  onPress={() => void act((s, tok) => s.api.setRule(tok, groupId, r.action, null))} />
              ) : null}
            </Actions>
          ) : null}
          {data.group && data.canEdit && r.canSet === false && !r.orgOnly ? (
            <Text style={{ color: t.muted, fontSize: 14, marginTop: 6 }}>Only people in this {noun} can change this rule, because it is about its own members, admins or roles.</Text>
          ) : null}
        </Card>
      ))}
      <Body muted style={{ fontSize: 14 }}>
        Organization admins can change rules, except the ones about the members, admins and roles of a Space, team or
        project they are not in. Anyone can leave one or step down from a role.
        These rules are this app’s own gate. Inviting and membership are <Text style={{ fontWeight: '600' }}>also</Text> checked
        when an invitation or membership is issued, so a rule here can tighten the app without weakening the record it
        keeps.
      </Body>

      {!data.group && me?.adminRule ? <Button label="How admins are added" kind="link" onPress={() => router.push(`/org/${orgParam(session!.instance)}/admins` as never)} /> : null}

      <SectionTitle>Changes</SectionTitle>
      {data.history.length === 0 ? <Body muted>No changes yet{data.group ? ` for this ${noun}` : ''}.</Body> : null}
      {data.history.map((h, i) => (
        <Text key={i} style={{ color: t.muted, fontSize: 14, marginBottom: 6 }}>
          {new Date(h.at).toLocaleString()} · {h.actor}: {h.label} — {h.to ? `now ${lower(h.to)}` : 'back to the inherited rule'}
          {h.from ? ` (was ${lower(h.from)})` : ''}
        </Text>
      ))}
    </Screen>
  );
}

function sourceText(r: Rule, inGroup: boolean, noun: string): string {
  if (inGroup && r.orgOnly) return 'Set by the organization for every Space, team and project';
  switch (r.source.kind) {
    case 'default': return inGroup ? 'The organization’s default' : 'Built-in default';
    case 'org': return inGroup ? 'From the organization’s rules' : 'Set by the organization';
    case 'group': return r.setHere ? `Set for this ${noun}` : `From ${r.source.groupName ?? 'the one above this'}`;
  }
}

const lower = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

const EMPTY: SimpleRule = { mode: 'any', verifiedMember: false, groupMember: false, groupAdmin: false, orgAdmin: false, roleIds: [] };

function RuleEditor({ rule, roles, atOrg, noun, onSave, onCancel }: {
  rule: Rule; roles: GovernanceView['roles']; atOrg: boolean; noun: string;
  onSave: (c: NonNullable<ReturnType<typeof fromSimpleRule>>) => void; onCancel: () => void;
}) {
  const t = useTheme();
  const simple = toSimpleRule(rule.condition);
  const [draft, setDraft] = useState<SimpleRule>(simple ?? EMPTY);
  const set = (patch: Partial<SimpleRule>) => setDraft((d) => ({ ...d, ...patch }));
  const toggleRole = (id: string, on: boolean) => set({ roleIds: on ? [...draft.roleIds, id] : draft.roleIds.filter((x) => x !== id) });
  // Org-wide actions (inviting people) have no group, so group membership means nothing there.
  const groupFacts = rule.inGroup;
  const condition = fromSimpleRule(draft);
  const group = atOrg ? 'of the Space, team or project in question' : `of this ${noun}`;

  return (
    <View style={{ marginTop: 12, borderTopWidth: 0.5, borderColor: t.border, paddingTop: 12 }}>
      {simple ? null : (
        <Body muted style={{ fontSize: 14 }}>This rule has more detail than this editor shows. Saving here replaces it.</Body>
      )}
      <Segmented label="Who may do this" value={draft.mode} onChange={(mode) => set({ mode })}
        options={[['any', 'Any of these'], ['all', 'All of these']]} />
      <Checkbox label="A member of the organization" checked={draft.verifiedMember} onChange={(v) => set({ verifiedMember: v })} />
      {groupFacts ? (
        <>
          <Checkbox label={`A member ${group}`} checked={draft.groupMember} onChange={(v) => set({ groupMember: v })} />
          <Checkbox label={`An admin ${group}`} checked={draft.groupAdmin} onChange={(v) => set({ groupAdmin: v })} />
        </>
      ) : null}
      <Checkbox label="An organization admin" checked={draft.orgAdmin} onChange={(v) => set({ orgAdmin: v })} />
      {roles.map((r) => (
        <Checkbox key={r.id} label={`Holder of ${r.name}${r.groupName ? ` (${r.groupName})` : ''}`}
          checked={draft.roleIds.includes(r.id)} onChange={(v) => toggleRole(r.id, v)} />
      ))}
      {!condition ? <Text style={{ color: t.muted, fontSize: 14, marginTop: 4 }}>Pick at least one.</Text> : null}
      <Actions>
        <Button label="Save" onPress={() => condition && onSave(condition)} disabled={!condition} />
        <Button label="Cancel" kind="secondary" onPress={onCancel} />
      </Actions>
    </View>
  );
}
