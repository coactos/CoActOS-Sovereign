/** Organization admins: the audit log — changes made and sign-in attempts, newest first. */
import { useState } from 'react';
import { Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { actionWords } from '../../../agent-words';
import type { AuditEntry } from '@coactos/client-core';
import { useLoad } from '../../../use-load';
import { Badge, Body, Button, Card, ErrorText, Screen, Segmented, useTheme } from '../../../ui';

/** What an AI agent did through the agent door. */
const agentDid = (e: AuditEntry) => (e.params.tool ? actionWords({ tool: e.params.tool, outcome: e.status >= 400 ? 'refused' : 'done' }) : 'Used the agent door');

/** Plain words for the routes people will see most (anything else shows its route). */
const WORDS: Array<[RegExp, string]> = [
  [/\/agent\/connect$/, 'An AI agent asked to join'],
  [/\/agent\/login$/, 'Signed in'],
  [/\/agent\/signatures\/:id\/request$/, 'Opened a role offered to it'],
  [/\/agent\/signatures\/:id\/sign$/, 'Accepted a role'],
  [/\/agent\/roles\/:id\/decline$/, 'Declined a role'],
  [/\/org\/agents\/links$/, 'Made a link for an AI agent'],
  [/\/org\/agents\/:id\/sponsor$/, 'Offered to answer for an AI agent'],
  [/POST \/api\/v1\/org\/agents\/:id\/tools\/code$/, 'Asked for a code to connect an AI tool'],
  [/\/org\/agents\/:id\/tools\/:tool$/, 'Disconnected an AI tool'],
  [/\/oauth\/authorize$/, 'Connected an AI tool to an agent'],
  [/\/org\/agents\/:id\/step-back$/, 'Stopped answering for an AI agent'],
  [/\/org\/agents\/:id\/pause$/, 'Paused an AI agent'],
  [/\/org\/agents\/:id\/resume$/, 'Resumed an AI agent'],
  [/\/org\/agents\/:id\/end$/, 'Ended an AI agent'],
  [/^POST \/api\/v1\/auth\/login$/, 'Signed in'],
  [/^POST \/api\/v1\/join$/, 'Joined the organization'],
  [/^POST \/setup\/start$/, 'Tried the setup code'],
  [/^POST \/api\/v1\/setup\/enroll$/, 'Set up the organization'],
  [/^POST \/api\/v1\/link\/sessions$/, 'A browser asked to be linked'],
  [/^POST \/api\/v1\/link\/sessions\/:id\/approve$/, 'Linked a browser'],
  [/^POST \/api\/v1\/devices\/:id\/revoke$/, 'Signed out a browser'],
  [/^POST \/api\/v1\/invites$/, 'Created an invitation'],
  [/^PATCH \/api\/v1\/me$/, 'Changed their name'],
  [/governance\/rules\/:action$/, 'Changed a governance rule'],
  [/^POST \/api\/v1\/circles$/, 'Created a group'],
  [/^PATCH \/api\/v1\/circles\/:id$/, 'Edited a group'],
  [/circles\/:id\/members(\/remove)?$/, 'Changed group members'],
  [/\/org\/admins\/changes$/, 'Proposed a change of admins'],
  [/\/org\/admins\/changes\/:id\/approve$/, 'Opened a change of admins to agree'],
  [/\/org\/admins\/changes\/:id\/accept$/, 'Opened becoming an admin to accept'],
  [/\/org\/admins\/changes\/:id\/decline$/, 'Said no to being an admin'],
  [/\/org\/admins\/changes\/:id\/withdraw$/, 'Withdrew a change of admins'],
  [/circles\/:id\/admins$/, 'Changed admins'],
  [/circles\/:id\/formalize$/, 'Made a group formal'],
  [/\/org\/members\/:did\/remove$/, 'Removed a member'],
  [/\/org\/former-members\/:did\/erase$/, 'Deleted the data of someone who left'],
  [/\/roles/, 'Changed roles'],
  [/\/role-/, 'Answered about a role'],
  [/\/agreements/, 'Worked on an agreement'],
  [/\/decisions/, 'Worked on a decision'],
  [/\/votes/, 'Worked on a vote'],
  [/\/tensions/, 'Worked on a tension'],
  [/\/meeting/, 'Worked on a meeting'],
  [/\/signature-ceremonies\/:id\/sign$/, 'Signed something'],
  [/\/purpose$/, 'Changed the purpose'],
  [/\/ai\/providers/, 'Changed AI providers'],
  [/\/ai\/conversations/, 'Used the AI assistant'],
  [/\/relationships/, 'Confirmed knowing someone'],
  [/\/calendar\/feed$/, 'Changed their calendar feed'],
  [/\/payments\/settings/, 'Changed payment settings'],
  [/\/payments\/items/, 'Changed what the organization collects for'],
  [/\/payments\/(record|:id\/dismiss)/, 'Recorded a payment by hand'],
  [/\/payments\/requests/, 'Asked for or answered a reimbursement'],
  [/\/payments/, 'Opened or changed a payment'],
  [/^PUT .*\/org\/server-update$/, 'Changed the nightly updates'],
  [/\/org\/server-update$/, 'Started an update of the server'],
  [/\/safety\/reports\/:id\/close$/, 'Dealt with a report'],
  [/\/chat\//, 'Changed a conversation'],
];

const describe = (e: AuditEntry) => {
  const key = `${e.method} ${e.route}`;
  if (e.route === '/mcp' || e.route.endsWith('/agent/mcp')) return agentDid(e);
  const word = WORDS.find(([r]) => r.test(key))?.[1];
  return word ?? key;
};

export default function Audit() {
  const t = useTheme();
  const router = useRouter();
  const [filter, setFilter] = useState<'all' | 'failures'>('all');
  const [more, setMore] = useState<AuditEntry[]>([]);
  const { data, error, session } = useLoad(async (s, tok) => {
    setMore([]);
    return s.api.auditLog(tok, { failures: filter === 'failures' });
  }, [filter]);
  const entries = [...(data?.entries ?? []), ...more];
  const loadMore = async () => {
    if (!session || !entries.length) return;
    const r = await session.api.auditLog(await session.token(), { before: entries.at(-1)!.id, failures: filter === 'failures' });
    setMore([...more, ...r.entries]);
  };

  return (
    <Screen title="Audit log" onBack={() => router.back()}>
      <Body muted style={{ fontSize: 14 }}>
        Changes made in this organization and sign-in attempts, kept for a year. It records who, when, from which address and what kind of change,
        never the content (messages, proposals and the like are not in it).
      </Body>
      <Segmented label="Show" value={filter} onChange={setFilter} options={[['all', 'Everything'], ['failures', 'Refused or failed']]} />
      <ErrorText error={error} />
      {entries.length ? <Card flush>{entries.map((e, i) => (
        <View key={e.id} style={{ paddingVertical: 12, paddingHorizontal: 16, borderTopWidth: i ? 1 : 0, borderColor: t.border }}>
          <View style={{ flexDirection: 'row', alignItems: 'center' }}>
            <Text style={{ color: t.fg, flex: 1, fontSize: 14 }}>
              <Text style={{ fontWeight: '600' }}>{e.who?.displayName ?? 'Someone not signed in'}</Text>{e.sponsor ? ` (AI agent, ${e.sponsor} answers for it)` : ''} · {describe(e)}
            </Text>
            {e.status >= 400 ? <Badge label={e.status === 403 ? 'Not allowed' : e.status === 429 ? 'Too many' : `Failed ${e.status}`} tone="danger" /> : null}
          </View>
          <Text style={{ color: t.muted, fontSize: 14 }}>
            {new Date(e.at).toLocaleString()} · {e.ip}{e.viaBrowser ? ' · linked browser' : ''}
            {Object.keys(e.params).some((k) => k !== 'tool') ? ` · ${Object.entries(e.params).filter(([k]) => k !== 'tool').map(([k, v]) => `${k} ${v}`).join(', ')}` : ''}
          </Text>
        </View>
      ))}</Card> : null}
      {data && !entries.length ? <Body muted>Nothing yet.</Body> : null}
      {entries.length && entries.length % 100 === 0 ? <Button label="Older" kind="link" onPress={() => void loadMore()} /> : null}
    </Screen>
  );
}
