/** The organization's directory: everyone's card, open to its members. */
import { useState } from 'react';
import { useRouter } from 'expo-router';
import { countMembers } from '@coactos/client-core';
import { useOrg } from '../../../org-context';
import { MemberCard } from '../../../member-card';
import { orgParam } from '../../../session';
import { useLoad } from '../../../use-load';
import { Body, Button, ErrorText, Field, Screen } from '../../../ui';

/** Large organizations are shown a part at a time. */
const PART = 40;

export default function Members() {
  const router = useRouter();
  const { me } = useOrg();
  const { data, error, session } = useLoad((s, tok) => s.api.members(tok), []);
  const [query, setQuery] = useState('');
  const [parts, setParts] = useState(1);
  const members = data?.members ?? [];
  const q = query.trim().toLowerCase();
  const found = members.filter((m) => !q || [m.displayName, m.agent?.about, m.agent ? 'AI agent' : null, m.profile?.label, m.profile?.purpose, ...(m.profile?.details ?? []).map((d) => d.value), ...(m.skills ?? []).map((s) => s.name)]
    .some((v) => v?.toLowerCase().includes(q)));
  const base = session ? `/org/${orgParam(session.instance)}` : '';
  return (
    <Screen title={data ? `Members (${countMembers(members)})` : 'Members'} onBack={() => router.back()}>
      <ErrorText error={error} />
      {members.length > 8 ? <Field label="Search" placeholder="Name, profile or skill" value={query} onChangeText={(v) => { setQuery(v); setParts(1); }} autoCorrect={false} /> : null}
      {data && !found.length ? <Body muted>Nobody matches that.</Body> : null}
      {found.slice(0, parts * PART).map((m) => (
        <MemberCard key={m.did} member={m} orgName={me?.org.name ?? ''} you={m.did === me?.did}
          onPress={() => router.push(`${base}/member/${encodeURIComponent(m.did)}` as never)} />
      ))}
      {found.length > parts * PART ? <Button label={`Show more (${found.length - parts * PART})`} kind="secondary" onPress={() => setParts(parts + 1)} /> : null}
      {data && me?.former ? <Button label={`People who left (${me.former})`} kind="link" onPress={() => router.push(`${base}/former-members` as never)} /> : null}
      {data ? <Body muted>Each card shows the profile and skills that person chose for {me?.org.name}.</Body> : null}
    </Screen>
  );
}
