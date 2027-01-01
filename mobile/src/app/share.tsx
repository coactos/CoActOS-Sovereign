/** Share one of the person's own links or documents: first the organization, then the Space, team or project. */
import { useCallback, useState } from 'react';
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { useBack } from '../go-back';
import { documentStore, personalSpace, shareStore, type ItemShare, type ShareKind } from '../personal-space';
import { IS_WEB, knownOrgs, openOrg } from '../session';
import { sharePlaces, type SharePlace } from '../share-places';
import { shareNow } from '../share-sync';
import { sameOrg } from '../org-skills';
import { waitingForChoice } from '../restored-orgs';
import { Actions, Body, Button, Card, CardTitle, ErrorText, Row, Screen, SectionTitle } from '../ui';

interface Org { url: string; orgName: string }
type There = { places: SharePlace[] } | { why: string };

export default function ShareScreen() {
  const router = useRouter();
  const { kind, id } = useLocalSearchParams<{ kind: ShareKind; id: string }>();
  const [name, setName] = useState('');
  const [orgs, setOrgs] = useState<Org[] | null>(null);
  const [shares, setShares] = useState<ItemShare[]>([]);
  const [org, setOrg] = useState<Org | null>(null);
  const [there, setThere] = useState<There | null>(null);
  const [place, setPlace] = useState<SharePlace | null>(null);
  const [done, setDone] = useState<'shared' | 'waiting' | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const choose = useCallback(async (o: Org) => {
    setOrg(o); setThere(null); setPlace(null); setError(null);
    try {
      if ((await waitingForChoice([o.url])).length) return setThere({ why: `This phone was restored. Open ${o.orgName} first and answer what it asks there.` });
      const s = await openOrg(o.url);
      const token = await s.token();
      const [me, { circles }] = await Promise.all([s.api.me(token), s.api.circles(token)]);
      if (me.can['content.share'] === undefined) return setThere({ why: `${o.orgName} needs an update of its server before you can share there. Its admins can do that.` });
      const places = sharePlaces(circles);
      setThere(places.length ? { places } : { why: `You are not in any Space of ${o.orgName} yet.` });
    } catch (e) { setError((e as Error).message); setOrg(null); }
  }, []);

  useFocusEffect(useCallback(() => {
    if (IS_WEB) return;
    void (async () => {
      const [title, known, all] = await Promise.all([
        kind === 'document' ? documentStore.get(id).then((d) => d.document.title) : personalSpace.listAssets().then((l) => l.find((a) => a.uuid === id)?.name ?? ''),
        knownOrgs(), shareStore.list(),
      ]);
      setName(title); setOrgs(known); setShares(all.filter((s) => s.kind === kind && s.itemUuid === id && s.status !== 'removed'));
      if (known.length === 1) await choose(known[0]);
    })().catch((e: Error) => setError(e.message));
  }, [kind, id, choose]));

  const share = async () => {
    setBusy(true); setError(null);
    try { setDone(await shareNow({ kind, itemUuid: id, org: org!.url, groupId: place!.id, groupName: place!.name })); }
    catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };
  const back = useBack('/personal');

  if (IS_WEB) return <Screen title="Share" onBack={back}><Body>Your links and documents are on your phone. Share them from the CoActOS app.</Body></Screen>;
  if (done && place) {
    return (
      <Screen title="Share" onBack={back}>
        <Card>
          <CardTitle>{done === 'shared' ? `Shared in ${place.name}` : `Not there yet`}</CardTitle>
          <Body>{done === 'shared' ? `Its members find it under ${kind === 'link' ? 'Links' : 'Documents'}, with your name.` : `${org!.orgName} could not be reached. The app sends it as soon as it can.`}</Body>
          <Button label="Done" onPress={back} />
        </Card>
      </Screen>
    );
  }
  if (place && org) {
    return (
      <Screen title="Share" onBack={() => setPlace(null)}>
        <Card>
          <CardTitle>{`Share “${name}” in ${place.name}?`}</CardTitle>
          <Body>{place.members === 1 ? 'You are its only member for now. Whoever joins can open it, with your name on it.' : `Its ${place.members} members can open it, and so can whoever joins later. They see that it is from you.`}</Body>
          <Body muted>{kind === 'link'
            ? `When you change the link, it changes there too. What it leads to is not copied, so they may need access to that.`
            : `${org.orgName}’s server gets a copy. It changes only when you choose to update it.`} You can take it back at any time.</Body>
          <ErrorText error={error} />
          <Actions even>
            <Button label="Share" busy={busy} onPress={() => void share()} />
            <Button label="Cancel" kind="secondary" disabled={busy} onPress={() => { setPlace(null); setError(null); }} />
          </Actions>
        </Card>
      </Screen>
    );
  }
  return (
    <Screen title={name ? `Share “${name}”` : 'Share'} onBack={back}>
      <ErrorText error={error} />
      {orgs?.length === 0 ? <><Body>You share in a Space of an organization. Join or start one first.</Body><Button label="Find an organization" onPress={() => router.push('/find-organization' as never)} /></> : null}
      {orgs && orgs.length > 1 ? (
        <>
          <SectionTitle>Organization</SectionTitle>
          {orgs.map((o) => <Row key={o.url} title={o.orgName} strong={o.url === org?.url} onPress={() => void choose(o)} />)}
        </>
      ) : null}
      {org ? (
        <>
          <SectionTitle>{`Where in ${org.orgName}?`}</SectionTitle>
          {!there ? <Body muted>Looking…</Body> : 'why' in there ? <Body muted>{there.why}</Body> : there.places.map((p) => {
            const already = shares.some((s) => s.groupId === p.id && sameOrg(s.org, org.url));
            return (
              <Row key={p.id} title={p.name}
                subtitle={[p.inside.length ? `in ${p.inside.join(' › ')}` : '', already ? 'already shared here' : `${p.members} member${p.members === 1 ? '' : 's'}`].filter(Boolean).join(' · ')}
                onPress={already ? undefined : () => setPlace(p)} />
            );
          })}
        </>
      ) : null}
    </Screen>
  );
}
