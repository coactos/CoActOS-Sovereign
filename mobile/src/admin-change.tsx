/** What a change of admins says, exactly as it is signed; and proposing one from a member's card. */
import { useState } from 'react';
import { Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { describeAdminRule, type AdminChangeStatement, type MemberSummary } from '@coactos/client-core';
import { changeMeans, changeTitle } from './admin-words';
import { useOrg } from './org-context';
import { orgParam } from './session';
import { Body, Button, Card, CardTitle, ErrorText, useTheme } from './ui';

export function AdminChangeText({ s }: { s: AdminChangeStatement }) {
  const t = useTheme();
  const line = (label: string, value: string) => (
    <View style={{ marginTop: 10 }}>
      <Text style={{ color: t.muted, fontSize: 14 }}>{label}</Text>
      <Text style={{ color: t.fg, fontSize: 16, lineHeight: 22 }}>{value}</Text>
    </View>
  );
  return (
    <Card>
      <CardTitle>{changeTitle(s)}</CardTitle>
      <Body style={{ marginTop: 6 }}>{changeMeans(s)}</Body>
      {line('Organization', s.organization.name)}
      {s.newRule ? line('New rule', describeAdminRule(s.newRule)) : null}
      {s.change === 'step_down' ? null : line(s.newRule ? 'Rule now' : 'Rule', describeAdminRule(s.rule))}
      {line('Proposed by', `${s.proposedBy.name}, ${new Date(s.proposedAt).toLocaleDateString()}`)}
    </Card>
  );
}

/** On a member's card, for admins: make them an admin, stop that, or step down. */
export function AdminActions({ member, you }: { member: MemberSummary; you: boolean }) {
  const router = useRouter();
  const { me, session } = useOrg();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!me?.adminRule || !session || !me.isOrgAdmin || member.agent) return null;
  const change = you ? 'step_down' : member.isOrgAdmin ? 'remove' : 'add';
  const start = async () => {
    setBusy(true); setError(null);
    try {
      const { id } = await session.api.startAdminChange(await session.token(), change === 'step_down' ? { change } : { change, did: member.did });
      router.push(`/org/${orgParam(session.instance)}/admin-change/${id}` as never);
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <>
      <ErrorText error={error} />
      <Button label={you ? 'Step down as admin' : member.isOrgAdmin ? 'Propose that they stop being an admin' : 'Propose as an admin'} kind="link" full busy={busy} onPress={() => void start()} />
    </>
  );
}
