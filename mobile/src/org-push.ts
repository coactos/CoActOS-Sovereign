/**
 * Word from an organization while the app is closed. The phone registers with
 * CoActOS's sending service, once for each organization, and gives that
 * organization's server only the handle it gets back.
 */
import { forgetPhone, PUSH_SERVICE, registerPhone } from '@coactos/client-core';
import type { PushRegistration } from './push';
import type { OrgSession } from './session';

const SERVICE = process.env.EXPO_PUBLIC_PUSH_SERVICE || PUSH_SERVICE;
const KEY = (org: string) => `coactos-shell:push:${org}`;
const done = new Map<string, Promise<void>>();

/** Not on every answer from a server: how long to wait before trying one again that would not take the handle. */
const AGAIN_MS = 5 * 60_000;

/** Once per launch for each organization, and again if it did not work or its server was too old to take it. A failure is never the person's problem. */
export function registerPush(s: Pick<OrgSession, 'instance' | 'api' | 'token'>, registration: () => Promise<PushRegistration | null>, again = AGAIN_MS): Promise<void> {
  const have = done.get(s.instance);
  if (have) return have;
  const run = (async () => {
    const phone = await registration();
    if (!phone) { done.delete(s.instance); return; }
    const handle = await registerPhone({ ...phone, handle: localStorage.getItem(KEY(s.instance)) ?? undefined }, SERVICE);
    localStorage.setItem(KEY(s.instance), handle);
    const { push } = await s.api.registerPushToken(await s.token(), handle);
    // It may be updated while the app stays open.
    if (!push) setTimeout(() => done.delete(s.instance), again);
  })().catch(() => { done.delete(s.instance); });
  done.set(s.instance, run);
  return run;
}

/** After leaving: its server can reach this phone no more, whatever it still remembers. */
export async function forgetPush(org: string): Promise<void> {
  done.delete(org);
  try {
    const handle = localStorage.getItem(KEY(org));
    if (!handle) return;
    localStorage.removeItem(KEY(org));
    await forgetPhone(handle, SERVICE);
  } catch { /* its server has dropped the handle too */ }
}
