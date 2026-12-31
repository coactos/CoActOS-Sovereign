/**
 * coactos:// links opened from outside the app, such as "Open in the CoActOS app" on an
 * organization's page. The phone hands them over through `@capacitor/app`; the page where
 * a link leads shows what it does and asks before anything happens.
 */
import { Capacitor } from '@capacitor/core';
import { App } from '@capacitor/app';
import { buildCoactosLink, parseCoactosLink } from '@coactos/client-core/protocol';

/** The slice of `@capacitor/app` that brings links. */
export interface LinkPort {
  /** The link the app was started with, if it was. */
  getLaunchUrl(): Promise<{ url?: string } | null | undefined | void>;
  addListener(event: 'appUrlOpen', cb: (e: { url?: string }) => void): Promise<unknown>;
}

const linkPort = (): LinkPort | null => (Capacitor.isNativePlatform() ? App as unknown as LinkPort : null);

/**
 * Where a link leads, or null when it is not for here. Anyone can put a link on a page, so signing in
 * a computer ("link") is left out: for that, the person scans the code on the computer they sit at.
 */
export function linkDestination(url: unknown): string | null {
  try {
    const link = parseCoactosLink(String(url));
    return link.kind === 'join' || link.kind === 'apply' || link.kind === 'setup' ? `/add?link=${encodeURIComponent(buildCoactosLink(link))}` : null;
  } catch { return null; }
}

const USED = 'coactos-shell:link-used';
/** Not the link itself, which may still let someone in. */
const mark = (s: string): string => { let h = 5381; for (let i = 0; i < s.length; i++) h = (h * 33 + s.charCodeAt(i)) >>> 0; return `${s.length}.${h}`; };

/**
 * Calls `cb` with the page for each link that is opened. Android gives the link the app was started with
 * again when the app is reopened from the list of recent apps, so a link that did its work is left alone then.
 */
export function onLinkOpened(cb: (page: string) => void, port: LinkPort | null = linkPort(), store: Pick<Storage, 'getItem'> | null = typeof localStorage === 'undefined' ? null : localStorage): void {
  if (!port) return;
  let last: string | null = null;
  const take = (url: unknown) => { const page = linkDestination(url); if (page) { last = page; cb(page); } };
  void port.addListener('appUrlOpen', (e) => take(e?.url)).catch(() => {});
  void port.getLaunchUrl().then((e) => {
    const page = linkDestination(e?.url);
    if (page && page !== last && store?.getItem(USED) !== mark(page)) take(e!.url);
  }).catch(() => {});
}

/** The person joined, applied or set up the organization with this link. */
export function linkUsed(url: string, store: Pick<Storage, 'setItem'> = localStorage): void {
  const page = linkDestination(url);
  if (page) store.setItem(USED, mark(page));
}
