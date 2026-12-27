/** The page behind a membership card's code: what this organization's server says about the person showing it. */
import { iconColor, initialsOf } from '@coactos/client-core/profiles';
import { PUBLIC_ICON } from '../public-style.js';
import type { MembershipCard } from './member-icon-service.js';

const esc = (s: unknown): string => String(s ?? '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const day = (d: Date) => d.toLocaleDateString('en', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' });

const page = (title: string, body: string) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${esc(title)}</title>
${PUBLIC_ICON}
<style>
 body { font: 17px/1.5 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; margin: 0; padding: 3rem 1.25rem; background: #e9f8e1; color: #1f1b3a; }
 main { max-width: 24rem; margin: 0 auto; }
 .card { background: #fff; border-radius: 20px; padding: 24px; box-shadow: 10px 10px 0 #b9e8a2; }
 .icon { width: 84px; height: 84px; border-radius: 50%; display: grid; place-items: center; color: #fff; font-weight: 700; font-size: 32px; object-fit: cover; }
 h1 { font-size: 1.6rem; line-height: 1.2; margin: 16px 0 4px; overflow-wrap: anywhere; }
 p { margin: 4px 0; }
 .soft { color: #5a5675; }
 .ok { background: #e9f8e1; color: #1d5a0b; border-radius: 12px; padding: 10px 14px; font-weight: 650; margin-top: 18px; }
 .no { background: #fff1e2; color: #7a3b00; }
 .note { margin-top: 28px; font-size: .92rem; }
</style>
</head>
<body><main>${body}</main></body>
</html>`;

export function renderCardPage(c: MembershipCard | null, host: string): string {
  if (!c) {
    return page('Membership card', `<div class="card"><h1>This card is not valid</h1>
<p class="ok no">A card works for five minutes. Ask the person to show it again.</p></div>`);
  }
  const icon = c.icon.picture
    ? `<img class="icon" src="${esc(c.icon.picture)}" alt="">`
    : `<div class="icon" style="background:${esc(iconColor(c.icon, c.did))}" aria-hidden="true">${esc(initialsOf(c.displayName))}</div>`;
  return page(`${c.displayName}, ${c.orgName}`, `<div class="card">${icon}
<h1>${esc(c.displayName)}</h1>
<p><strong>${esc(c.orgName)}</strong></p>
<p class="soft">${c.isOrgAdmin ? 'Organization admin' : 'Member'} since ${esc(day(c.joinedAt))}</p>
<p class="ok">A current member, confirmed just now</p></div>
<p class="note soft">This comes from ${esc(host)}, the server of ${esc(c.orgName)}. Check that this is the address you expect.</p>`);
}
