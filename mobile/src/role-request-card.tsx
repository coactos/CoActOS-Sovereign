/** Something waiting for approval under a role: what it is, and the buttons for whoever may answer or withdraw it. */
import { useState } from 'react';
import { Text } from 'react-native';
import type { RoleRequest } from '@coactos/client-core';
import { nameOf } from './agent-words';
import { requestReason, requestWords } from './role-words';
import type { OrgSession } from './session';
import { Actions, Body, Button, Card, Field, useTheme } from './ui';

type Act = (fn: (s: OrgSession, token: string) => Promise<unknown>) => Promise<boolean>;

export function RoleRequestCard({ request: r, act, showRole }: { request: RoleRequest; act: Act; showRole?: boolean }) {
  const t = useTheme();
  const [refusing, setRefusing] = useState(false);
  const [why, setWhy] = useState('');
  const [busy, setBusy] = useState(false);
  const run = (fn: Parameters<Act>[0]) => { setBusy(true); void act(fn).finally(() => setBusy(false)); };
  return (
    <Card>
      <Text style={{ color: t.fg, fontSize: 16, fontWeight: '600' }}>{requestWords(r)}</Text>
      <Body muted style={{ marginTop: 4, marginBottom: 0 }}>
        {r.yours ? 'You asked' : `${nameOf(r.requestedBy)} asks`}{showRole ? ` as ${r.roleName}` : ''}{r.expense ? `, dated ${r.expense.occurredOn}` : ''}. {requestReason(r)}.
      </Body>
      {r.canDecide ? (
        refusing ? (
          <>
            <Field label="Why not? (optional)" value={why} onChangeText={setWhy} multiline />
            <Actions>
              <Button label="Refuse" kind="danger" busy={busy} onPress={() => run((s, tok) => s.api.answerRoleRequest(tok, r.id, false, why))} />
              <Button label="Back" kind="link" onPress={() => setRefusing(false)} />
            </Actions>
          </>
        ) : (
          <Actions>
            <Button label="Approve" busy={busy} onPress={() => run((s, tok) => s.api.answerRoleRequest(tok, r.id, true))} />
            <Button label="Refuse" kind="secondary" onPress={() => setRefusing(true)} />
          </Actions>
        )
      ) : r.yours ? (
        <Button label="Withdraw" kind="link" onPress={() => run((s, tok) => s.api.withdrawRoleRequest(tok, r.id))} />
      ) : null}
    </Card>
  );
}
