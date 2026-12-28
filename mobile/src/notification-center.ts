/**
 * Unread notifications in every organization this device is in, for the bell on
 * every page. One wait per organization, shared by the whole app, and only while
 * the app is in front: a device that waits counts as connected and gets no pushes.
 */
import { useSyncExternalStore } from 'react';
import { AppState } from 'react-native';
import { registerPush } from './org-push';
import { devicePushRegistration } from './push';
import { browserClient, IS_WEB, knownOrgs, openOrg, WEB_INSTANCE } from './session';

export interface OrgUnread { org: string; orgName: string; unread: number; /** Chat messages not read on this device. */ messages: number; /** Changes whenever something new arrives. */ latest: number }

let state: readonly OrgUnread[] = [];
const listeners = new Set<() => void>();
const waiting = new Map<string, AbortController>();
let awake = true;
/** Waits until the app is in front again. */
export const whenInFront = (): Promise<void> => (awake ? Promise.resolve() : new Promise((ok) => { back.push(ok); }));
let back: Array<() => void> = [];
/** Ends when the app leaves the front: a wait that goes on makes the server think this device is being looked at. */
export const whileInFront = (): AbortSignal => front.signal;
let front = new AbortController();

function publish(next: readonly OrgUnread[]) { state = next; for (const l of listeners) l(); }
function patch(org: string, change: Partial<OrgUnread>) {
  const cur = state.find((o) => o.org === org);
  if (!cur || Object.entries(change).every(([k, v]) => cur[k as keyof OrgUnread] === v)) return;
  publish(state.map((o) => (o.org === org ? { ...o, ...change } : o)));
}

async function joined(): Promise<Array<{ org: string; orgName: string }>> {
  if (IS_WEB) {
    const c = await browserClient();
    if (!(await c.linked())) return [];
    return [{ org: WEB_INSTANCE, orgName: state[0]?.orgName ?? (await c.api.info()).orgName ?? 'Organization' }];
  }
  return (await knownOrgs()).map((o) => ({ org: o.url, orgName: o.orgName }));
}

const pause = (ms: number) => new Promise((ok) => setTimeout(ok, ms));

async function follow(org: string, me: AbortController) {
  let cursors: { since: number; notificationsSince?: number } = { since: 0 };
  let failures = 0;
  while (!me.signal.aborted) {
    try {
      const s = await openOrg(org);
      const r = await s.api.events(await s.token(), cursors, cursors.notificationsSince === undefined ? 0 : 25, me.signal);
      failures = 0;
      void registerPush(s, devicePushRegistration);
      if (me.signal.aborted) break;
      patch(org, { unread: r.unreadNotifications, messages: r.unreadMessages ?? 0, latest: r.latestNotification });
      cursors = { since: r.latestSeq, notificationsSince: r.latestNotification };
    } catch (e) {
      if (me.signal.aborted) break;
      // Signed out here: nothing to wait for until a page asks again.
      if ((e as { status?: number }).status === 401) break;
      await pause(Math.min(60_000, 3000 * 2 ** failures++));
    }
  }
  if (waiting.get(org) === me) waiting.delete(org);
}

function stopAll() { for (const w of waiting.values()) w.abort(); waiting.clear(); }

/** Bring the list of organizations up to date and wait for news in each. Called whenever a page with a bell comes to the front. */
export async function watchNotifications(): Promise<void> {
  let orgs: Array<{ org: string; orgName: string }>;
  try { orgs = await joined(); } catch { return; }
  for (const [org, w] of waiting) if (!orgs.some((o) => o.org === org)) { w.abort(); waiting.delete(org); }
  const next = orgs.map((o) => ({ unread: 0, messages: 0, latest: 0, ...state.find((x) => x.org === o.org), ...o }));
  if (JSON.stringify(next) !== JSON.stringify(state)) publish(next);
  if (!awake) return;
  for (const { org } of orgs) {
    if (waiting.has(org)) continue;
    const me = new AbortController();
    waiting.set(org, me);
    void follow(org, me);
  }
}

AppState.addEventListener('change', (s) => {
  const now = s === 'active';
  if (now === awake) return;
  awake = now;
  if (awake) {
    front = new AbortController();
    for (const go of back.splice(0)) go();
    void watchNotifications();
  } else {
    front.abort();
    stopAll();
  }
});

/** After reading some here, without waiting for the server to say so. */
export const setUnread = (org: string, unread: number): void => patch(org, { unread });

export function useNotifications(): readonly OrgUnread[] {
  return useSyncExternalStore((l) => { listeners.add(l); return () => { listeners.delete(l); }; }, () => state, () => state);
}
