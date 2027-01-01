/**
 * Keeps the copies of the person's links and documents in Spaces right (phone only). Runs
 * when an organization is opened and after every change; while one cannot be reached it is
 * tried again every minute the app is open.
 */
import { isDue, settleShare } from './share-engine';
import { shareStore, type ItemShare } from './personal-space';
import { onlySendable } from './restored-orgs';
import { IS_WEB, knownOrgs, openOrg } from './session';
import { sameOrg } from './org-skills';

const RETRY_MS = 60_000;
let retry: ReturnType<typeof setTimeout> | null = null;
/** One at a time, so that nothing is sent twice at once. */
let turn: Promise<unknown> = Promise.resolve();
const inTurn = <T>(fn: () => Promise<T>): Promise<T> => {
  const next = turn.then(fn);
  turn = next.catch(() => {});
  return next;
};

/** Throws when the organization cannot be reached. */
async function settle(id: string): Promise<void> {
  const s = (await shareStore.list()).find((x) => x.id === id);
  if (!s) return;
  const org = await openOrg(s.org);
  const outcome = await settleShare(s, org.api, await org.token(), () => shareStore.content(id));
  if (outcome) await shareStore.record(id, outcome);
}

const again = () => { retry ??= setTimeout(() => { retry = null; void syncShares(); }, RETRY_MS); };

/** Everything that waits, or only what waits for one organization. Never throws. */
export function syncShares(org?: string): Promise<void> {
  if (IS_WEB) return Promise.resolve();
  return inTurn(async () => {
    try {
      const due = (await shareStore.list()).filter((s) => isDue(s) && (!org || sameOrg(s.org, org)));
      if (!due.length) return;
      const joined = (await knownOrgs()).map((o) => o.url);
      const open = await onlySendable([...new Set(due.map((s) => s.org))].filter((o) => joined.some((j) => sameOrg(j, o))));
      for (const o of open) {
        for (const s of due.filter((x) => x.org === o)) {
          try { await settle(s.id); } catch { again(); break; }
        }
      }
    } catch (e) { console.warn('What is shared could not be brought up to date', e); }
  });
}

/** Share now. What the organization refuses is not kept; what it did not hear is sent later. */
export async function shareNow(share: Pick<ItemShare, 'kind' | 'itemUuid' | 'org' | 'groupId' | 'groupName'>): Promise<'shared' | 'waiting'> {
  const { id } = await shareStore.add(share);
  return inTurn(async () => {
    try { await settle(id); } catch { again(); return 'waiting' as const; }
    const now = (await shareStore.list()).find((s) => s.id === id);
    if (now?.status === 'removed' || (now?.status === 'waiting' && now.error)) {
      await shareStore.record(id, 'gone');
      throw new Error(now.error ?? 'It could not be shared: that place is no longer there.');
    }
    return 'shared' as const;
  });
}

/** Bring copies up to date, or take them back, now. Says so when one could not be reached. */
export async function settleNow(ids: string[]): Promise<void> {
  await inTurn(async () => {
    for (const id of ids) {
      try { await settle(id); } catch { again(); throw new Error('The organization could not be reached. Try again when you are connected.'); }
    }
  });
}
