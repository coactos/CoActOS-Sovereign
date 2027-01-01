/** Leaving an organization, removing someone from it, and taking one you are no longer in off this phone. */
import { forgetPush } from './org-push';
import { useState } from 'react';
import { useRouter } from 'expo-router';
import type { DeparturePreview, MemberSummary } from '@coactos/client-core';
import { useOrg } from './org-context';
import { whatEnds } from './leaving-words';
import { refreshPeople } from './people';
import { knownOrgs } from './session';
import { getDevice } from './device';
import { currentOrg } from './shell-client';
import { shareStore } from './personal-space';
import { sameOrg } from './org-skills';
import { PERSONAL_PLACE } from './place';
import { Body, Button, Card, CardTitle, ErrorText } from './ui';

/** This phone no longer lists the organization. */
export async function forgetOrg(url: string): Promise<void> {
  void forgetPush(url);
  await shareStore.forget(url).catch(() => { /* only tidies up */ });
  await (await getDevice()).instances.remove(url);
  if (currentOrg.get() === url) currentOrg.set((await knownOrgs())[0]?.url ?? PERSONAL_PLACE);
}

/** On a member's card: for yourself, leaving; for others, removing them if the organization's rules let you. */
export function LeaveOrRemove({ member, you }: { member: MemberSummary; you: boolean }) {
  const router = useRouter();
  const { me, session } = useOrg();
  const [preview, setPreview] = useState<DeparturePreview | null>(null);
  const [shared, setShared] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // An admin has to stop being one before they can be removed. A server from before this has no such rule.
  if (!me || !session || (member.isOrgAdmin && !(you && me.adminRule)) || member.agent || me.can['org.remove'] === undefined) return null;
  if (you ? session.kind !== 'phone' : !me.can['org.remove']) return null;

  const run = async (what: () => Promise<void>) => {
    setBusy(true); setError(null);
    try { await what(); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };
  const look = () => run(async () => {
    const found = await session.api.departure(await session.token(), member.did);
    setShared(you ? (await shareStore.list()).filter((s) => sameOrg(s.org, session.instance) && s.status !== 'removed').length : 0);
    setPreview(found);
  });
  const go = () => run(async () => {
    if (you) {
      await session.api.leaveOrganization(await session.token());
      await forgetOrg(session.instance);
      router.replace((currentOrg.get() === PERSONAL_PLACE ? '/personal' : '/spaces') as never);
      return;
    }
    await session.api.removeMember(await session.token(), member.did);
    void refreshPeople(session);
    router.back();
  });

  if (!preview) {
    return (
      <>
        <ErrorText error={error} />
        <Button label={you ? `Leave ${me.org.name}` : `Remove from ${me.org.name}`} kind="link" full busy={busy} onPress={() => void look()} />
      </>
    );
  }
  return (
    <Card>
      <CardTitle>{you ? `Leave ${me.org.name}?` : `Remove ${member.displayName}?`}</CardTitle>
      {whatEnds(preview, me.org.name, you).map((line) => <Body key={line} style={{ marginTop: 6 }}>{line}</Body>)}
      {shared ? <Body style={{ marginTop: 6 }}>{`${shared === 1 ? 'One link or document you shared there stays' : `${shared} links or documents you shared there stay`} in its Spaces, and you can no longer take ${shared === 1 ? 'it' : 'them'} back. To take ${shared === 1 ? 'it' : 'them'} back first, open ${shared === 1 ? 'it' : 'them'} in My Personal Space.`}</Body> : null}
      <ErrorText error={error} />
      <Button label={you ? 'Yes, leave' : `Yes, remove ${member.displayName}`} busy={busy} onPress={() => void go()} />
      <Button label={you ? 'Stay' : 'Cancel'} kind="secondary" disabled={busy} onPress={() => setPreview(null)} />
    </Card>
  );
}

/** Shown where an organization says you are no longer a member. */
export function FormerOrg({ url, name, onForgotten }: { url: string; name: string; onForgotten: () => void }) {
  return (
    <Card>
      <CardTitle>{`You are no longer a member of ${name}`}</CardTitle>
      <Body muted>To come back, ask an admin there for a new invitation.</Body>
      <Button label="Take it off this phone" kind="secondary" onPress={() => void forgetOrg(url).then(onForgotten)} />
    </Card>
  );
}
