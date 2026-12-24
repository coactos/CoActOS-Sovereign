/** One list of notifications from every organization, newest first. */
import type { Notification } from '@coactos/client-core';

/** What has been fetched from one organization, newest first. */
export interface OrgFeed { org: string; orgName: string; items: Notification[]; /** It has older ones. */ more: boolean }
export type FeedItem = Notification & { org: string; orgName: string };

const at = (n: { createdAt: string }) => Date.parse(n.createdAt) || 0;
const oldest = (f: OrgFeed) => (f.items.length ? at(f.items[f.items.length - 1]) : Infinity);

/**
 * Everything that can be shown in the right order. When an organization has older
 * ones that were not fetched yet, anything older than its last one waits: something
 * could still belong in between.
 */
export function mergeFeeds(feeds: readonly OrgFeed[]): { items: FeedItem[]; more: boolean } {
  const horizon = Math.max(-Infinity, ...feeds.filter((f) => f.more).map(oldest));
  const items = feeds
    .flatMap((f) => f.items.map((n) => ({ ...n, org: f.org, orgName: f.orgName })))
    .filter((n) => at(n) >= horizon)
    .sort((a, b) => at(b) - at(a) || b.id - a.id);
  return { items, more: feeds.some((f) => f.more) };
}

/** The organizations to ask for older ones: those the list is waiting for. */
export function feedsToExtend(feeds: readonly OrgFeed[]): OrgFeed[] {
  const waiting = feeds.filter((f) => f.more);
  const horizon = Math.max(-Infinity, ...waiting.map(oldest));
  return waiting.filter((f) => oldest(f) === horizon);
}

/** The screen a notification leads to, within its organization; null when there is none. */
export function notificationPath(link: string | null): string | null {
  if (!link) return null;
  // Sent by servers from before the page for connecting had its own address.
  if (/^connection(\/|$)/.test(link)) return 'connect-member';
  // Only paths inside the organization: never another address, whatever the server sent.
  if (!/^[a-z][a-z-]*(\/[^/?#]+)?(\?[^#]*)?$/i.test(link) || link.includes('..')) return null;
  return link;
}
