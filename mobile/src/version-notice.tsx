/** Apps and servers are updated at different times. This says so, quietly, and only asks when something stops working. */
import { useCallback, useEffect, useState } from 'react';
import { useFocusEffect, useRouter } from 'expo-router';
import { standing, VERSION, type InstanceInfo, type ServerUpdate, type Standing } from '@coactos/client-core';
import { IS_WEB, openOrg, orgParam } from './session';
import { Actions, Body, Button, Card, CardTitle } from './ui';

const asked = new Map<string, Promise<InstanceInfo>>();

/** What an organization's server says about itself, asked once per launch. A browser gets its app from the server, so they always match. */
export function useStanding(org: string | null): { standing: Standing; server: string | undefined; newestApp?: string } {
  const [info, setInfo] = useState<{ org: string; info: InstanceInfo } | null>(null);
  const round = useRound();
  useEffect(() => {
    if (!org || IS_WEB) return undefined;
    let here = true;
    let p = asked.get(org);
    if (!p) {
      p = openOrg(org).then((s) => s.api.info());
      p.catch(() => asked.delete(org));
      asked.set(org, p);
    }
    p.then((i) => { if (here) setInfo({ org, info: i }); }).catch(() => { /* the page itself says it can't be reached */ });
    return () => { here = false; };
  }, [org, round]);
  return info?.org === org ? { standing: standing(info.info), server: info.info.version, newestApp: info.info.newestApp } : { standing: 'same', server: undefined };
}

/** What a host offers is asked again after this long. */
const FRESH_MS = 2 * 60_000;
const updates = new Map<string, { at: number; update: Promise<ServerUpdate> }>();
const listeners = new Set<() => void>();
function useRound() {
  const [round, setRound] = useState(0);
  useEffect(() => { const l = () => setRound((r) => r + 1); listeners.add(l); return () => { listeners.delete(l); }; }, []);
  return round;
}

/** After an update: ask the server again, everywhere it is shown. */
export function serverUpdated(org: string) {
  asked.delete(org); updates.delete(org);
  for (const l of listeners) l();
}

/** For admins: what its host offers for this organization's server, asked when the page is opened or the app comes back. Null when it can't be updated from here. */
export function useServerUpdate(org: string | null, admin: boolean): ServerUpdate | null {
  const [found, setFound] = useState<{ org: string; update: ServerUpdate } | null>(null);
  const round = useRound();
  const [back, setBack] = useState(0);
  useEffect(() => {
    if (typeof document === 'undefined') return undefined;
    const l = () => { if (!document.hidden) setBack((n) => n + 1); };
    document.addEventListener('visibilitychange', l);
    return () => document.removeEventListener('visibilitychange', l);
  }, []);
  useFocusEffect(useCallback(() => {
    if (org === null || !admin) return undefined;
    let here = true;
    const known = updates.get(org);
    let p = known && Date.now() - known.at < FRESH_MS ? known.update : null;
    if (!p) {
      p = openOrg(org).then(async (s) => s.api.serverUpdate(await s.token()));
      p.catch(() => updates.delete(org));
      updates.set(org, { at: Date.now(), update: p });
    }
    p.then((u) => { if (here) setFound({ org, update: u }); }).catch(() => { /* a server from before 1.0.12, or away */ });
    return () => { here = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [org, admin, round, back]));
  return admin && found?.org === org && found.update.hosted ? found.update : null;
}

const KEY = (org: string) => `coactos-shell:update-seen:${org}`;

export function VersionNotice({ org, name, admin }: { org: string; name: string; admin: boolean }) {
  const { standing: s, server, newestApp = server } = useStanding(org);
  const router = useRouter();
  const update = useServerUpdate(org, admin);
  const offered = s !== 'app-too-old' && update?.newest ? update : null;
  const pair = offered ? `offer ${offered.newest}` : `${VERSION} ${s === 'app-older' ? newestApp : server}`;
  const [closed, setClosed] = useState<string | null>(null);
  if (offered) {
    if (!offered.security && s !== 'server-too-old' && (closed === pair || localStorage.getItem(KEY(org)) === pair)) return null;
    return (
      <Card>
        <CardTitle>{offered.security ? `Security update for ${name}` : `An update for ${name}`}</CardTitle>
        <Body muted>{offered.security ? `Version ${offered.newest} closes a security problem. Install it as soon as you can.` : `Version ${offered.newest} is out, and its server is on ${offered.version}.${offered.nightly?.on ? ' It installs itself at night, within a day or two. You can also do it now.' : ''}`}</Body>
        <Actions>
          <Button label="See what is new" onPress={() => router.push(`/org/${orgParam(org)}/update` as never)} />
          {offered.security || s === 'server-too-old' ? null : <Button label="Not now" kind="secondary" onPress={() => { localStorage.setItem(KEY(org), pair); setClosed(pair); }} />}
        </Actions>
      </Card>
    );
  }
  if (s === 'same' || (s === 'server-older' && !admin)) return null;
  const must = s === 'app-too-old' || s === 'server-too-old';
  if (!must && (closed === pair || localStorage.getItem(KEY(org)) === pair)) return null;
  const [title, body] = {
    'app-older': ['A newer CoActOS app is available', `You have ${VERSION}, and ${newestApp} is out. Everything you use now keeps working.`],
    'app-too-old': ['Update the CoActOS app', `${name} needs a newer app than ${VERSION}. Your identity and everything on this phone stay as they are.`],
    'server-older': [`${name}’s server can be updated`, `It runs ${server}, and version ${VERSION} is out. Everything keeps working, and newer features stay hidden until then.`],
    'server-too-old': [`${name}’s server needs an update`, admin ? `It runs ${server}, which is too old for this app. Some things won’t work until it is updated.` : `It runs ${server}, which is too old for this app. Ask an admin of ${name} to update it. Some things won’t work until then.`],
  }[s];
  return (
    <Card>
      <CardTitle>{title}</CardTitle>
      <Body muted>{body}</Body>
      {must ? null : <Actions><Button label="OK" kind="secondary" onPress={() => { localStorage.setItem(KEY(org), pair); setClosed(pair); }} /></Actions>}
    </Card>
  );
}
