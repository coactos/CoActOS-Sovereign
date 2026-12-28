/** Apps and servers are updated at different times. This says so, quietly, and only asks when something stops working. */
import { useEffect, useState } from 'react';
import { standing, VERSION, type InstanceInfo, type Standing } from '@coactos/client-core';
import { IS_WEB, openOrg } from './session';
import { Actions, Body, Button, Card, CardTitle } from './ui';

const asked = new Map<string, Promise<InstanceInfo>>();

/** What an organization's server says about itself, asked once per launch. A browser gets its app from the server, so they always match. */
export function useStanding(org: string | null): { standing: Standing; server: string | undefined } {
  const [info, setInfo] = useState<{ org: string; info: InstanceInfo } | null>(null);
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
  }, [org]);
  return info?.org === org ? { standing: standing(info.info), server: info.info.version } : { standing: 'same', server: undefined };
}

const KEY = (org: string) => `coactos-shell:update-seen:${org}`;

export function VersionNotice({ org, name, admin }: { org: string; name: string; admin: boolean }) {
  const { standing: s, server } = useStanding(org);
  const pair = `${VERSION} ${server}`;
  const [closed, setClosed] = useState<string | null>(null);
  if (s === 'same' || (s === 'server-older' && !admin)) return null;
  const must = s === 'app-too-old' || s === 'server-too-old';
  if (!must && (closed === pair || localStorage.getItem(KEY(org)) === pair)) return null;
  const [title, body] = {
    'app-older': ['A newer CoActOS app is available', `You have ${VERSION}, and ${name} is on ${server}. Everything you use now keeps working.`],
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
