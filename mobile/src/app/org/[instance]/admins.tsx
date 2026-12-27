/** The organization's admins: who they are, the rule for changing that, and what is proposed. */
import { useState } from 'react';
import { useRouter } from 'expo-router';
import { MAX_ADMIN_APPROVALS, describeAdminRule, type AdminRule } from '@coactos/client-core';
import { changeState, changeTitle } from '../../../admin-words';
import { useOrg } from '../../../org-context';
import { useLoad } from '../../../use-load';
import { orgParam } from '../../../session';
import { Avatar } from '../../../avatar';
import { Body, Button, Card, Checkbox, ErrorText, Field, Row, Screen, SectionTitle } from '../../../ui';

export default function Admins() {
  const router = useRouter();
  const { me } = useOrg();
  const { data, error, act, session } = useLoad((s, tok) => s.api.orgAdmins(tok), []);
  const [editing, setEditing] = useState(false);
  const base = session ? `/org/${orgParam(session.instance)}` : '';
  const open = (id: string) => router.push(`${base}/admin-change/${id}` as never);
  return (
    <Screen title="Admins" onBack={() => router.back()}>
      <ErrorText error={error} />
      {data ? (
        <>
          {data.changes.length ? <SectionTitle>Proposed</SectionTitle> : null}
          {data.changes.map((c) => <Row key={c.id} title={changeTitle(c.statement)} subtitle={c.you.canApprove || c.you.canAccept ? 'Waiting for you' : changeState(c)} onPress={() => open(c.id)} />)}
          {data.changes.length ? <SectionTitle>Admins now</SectionTitle> : null}
          {data.admins.map((a) => (
            <Row key={a.did} icon={<Avatar did={a.did} name={a.displayName} size={34} still />} title={`${a.displayName}${a.did === me?.did ? ' (you)' : ''}`}
              onPress={() => router.push(`${base}/member/${encodeURIComponent(a.did)}` as never)} />
          ))}
          {me?.isOrgAdmin ? <Body muted>To propose another admin, open that person’s card.</Body> : null}
          {me?.isOrgAdmin ? <Button label="Open Members" kind="secondary" onPress={() => router.push(`${base}/members` as never)} /> : null}

          <SectionTitle>How admins are added</SectionTitle>
          {editing ? (
            <RuleForm rule={data.rule} onCancel={() => setEditing(false)}
              onPropose={(rule) => void act(async (s, tok) => {
                const { id } = await s.api.startAdminChange(tok, { change: 'rule', rule });
                setEditing(false);
                open(id);
              })} />
          ) : (
            <Card>
              <Body>{describeAdminRule(data.rule)}</Body>
              <Body muted style={{ marginBottom: 0 }}>The same people have to agree before someone stops being an admin or this rule changes. If there are fewer people than it asks for, all of them have to. An admin can always step down, except the last one.</Body>
              {me?.isOrgAdmin ? <Button label="Propose another rule" kind="link" onPress={() => setEditing(true)} /> : null}
            </Card>
          )}
          <Button label="Membership record" kind="secondary" onPress={() => router.push(`${base}/membership-record` as never)} />
        </>
      ) : null}
    </Screen>
  );
}

function RuleForm({ rule, onPropose, onCancel }: { rule: AdminRule; onPropose: (r: AdminRule) => void; onCancel: () => void }) {
  const [admins, setAdmins] = useState(String(rule.admins));
  const [members, setMembers] = useState(String(rule.members));
  const [connection, setConnection] = useState(rule.connection);
  const n = (v: string, min: number) => (/^\d+$/.test(v.trim()) && Number(v) >= min && Number(v) <= MAX_ADMIN_APPROVALS ? Number(v) : null);
  const a = n(admins, 1);
  const m = n(members, 0);
  const next = a === null || m === null ? null : { admins: a, members: m, connection };
  return (
    <Card>
      <Field label="Admins who have to agree" keyboardType="number-pad" value={admins} onChangeText={setAdmins} hint={`1 to ${MAX_ADMIN_APPROVALS}. The admin who proposes counts.`} />
      <Field label="Other members who have to agree" keyboardType="number-pad" value={members} onChangeText={setMembers} hint={`0 to ${MAX_ADMIN_APPROVALS}`} />
      <Checkbox label="The new admin must be connected with a current admin" checked={connection} onChange={setConnection} />
      {next ? <Body muted>{describeAdminRule(next)}</Body> : null}
      <Button label="Propose this rule" disabled={!next} onPress={() => next && onPropose(next)} />
      <Button label="Cancel" kind="secondary" onPress={onCancel} />
    </Card>
  );
}
