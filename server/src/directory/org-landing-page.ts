/** The organization landing page, server-rendered so the domain works for anyone. */
import type { OrgLandingConfig } from './org-landing-service.js';
import { LANDSCAPE } from './landscape.js';
import { PUBLIC_ICON, PUBLIC_STYLE } from '../public-style.js';

const esc = (s: unknown): string => String(s ?? '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

/** A DID as "did:peer:4" plus the first few characters, so it never reads as a wall of text. */
function shortDid(did: string): string {
  const head = 'did:peer:4';
  const rest = did.startsWith(head) ? did.slice(head.length) : did;
  return `${head}${rest.slice(0, 6)}…`;
}

/** How to join, as the organization says it, with the button that does it. Nothing when neither is there. */
function joinPanel(cfg: OrgLandingConfig): string {
  const button = cfg.joinButton === 'join' ? '<a class="cta big" href="/join">Join this organization</a>'
    : cfg.joinButton === 'apply' ? '<a class="cta big" href="/apply">Apply to join</a>' : '';
  if (!button && !cfg.joinText) return '';
  const words = cfg.joinText || (cfg.joinButton === 'join'
    ? 'Become a member with the CoActOS app on your phone.'
    : 'Send an application with the CoActOS app on your phone. An admin reads it and answers you.');
  return `<section class="panel" aria-labelledby="join-title">
    <div class="panel-text">
      <h2 id="join-title">${cfg.hideName ? 'Become a member' : `Become a member of ${esc(cfg.orgName)}`}</h2>
      <p class="join-text">${esc(words)}</p>
    </div>
    ${button}
  </section>`;
}

export function renderOrgLandingPage(cfg: OrgLandingConfig): string {
  const title = cfg.hideName ? cfg.domain : cfg.orgName;
  const desc = !cfg.hideDescription && cfg.description ? `<p class="desc">${esc(cfg.description)}</p>` : '';
  const members = cfg.showMembers ? `<p class="members">Number of members: <strong>${cfg.memberCount}</strong></p>` : '';
  const picture = cfg.logoUrl
    ? `<div class="picture own"><img class="logo-img" src="${esc(cfg.logoUrl)}" alt="${cfg.hideName ? 'Organization logo' : `Logo of ${esc(cfg.orgName)}`}"></div>`
    : `<div class="picture">${LANDSCAPE}</div>`;
  const vtnBlock = cfg.vtnDid
    ? `<details class="vtn">
      <summary>Organization identity <code>${esc(shortDid(cfg.vtnDid))}</code></summary>
      <p class="full"><code id="vtn-did">${esc(cfg.vtnDid)}</code></p>
      <button type="button" class="copy" data-copy="vtn-did">Copy</button>
    </details>`
    : '';

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(cfg.hideDescription ? '' : cfg.description).slice(0, 200)}">
${PUBLIC_ICON}
<style>${PUBLIC_STYLE}
 body { padding: 0; min-height: 100vh; display: flex; flex-direction: column; }
 .bar { background: #fff; border-bottom: 1px solid #e2e0ee; }
 .bar > div { max-width: 68rem; margin: 0 auto; padding: .7rem 1.25rem; min-height: 68px; display: flex; align-items: center; justify-content: space-between; gap: 1rem; }
 .name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: #2b2370; font: 700 1.15rem/1.3 ui-rounded, "SF Pro Rounded", system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }
 .bar .cta { flex: none; }
 main { max-width: 68rem; padding: 3rem 1.25rem; flex: 1; }
 .hero { display: grid; grid-template-columns: 1fr 1fr; gap: 3rem; align-items: center; }
 h1 { font-size: clamp(2.2rem, 5vw, 3.4rem); line-height: 1.08; letter-spacing: -.02em; margin: 0 0 1rem; }
 .desc { white-space: pre-wrap; overflow-wrap: anywhere; font-size: 1.15rem; margin: 0 0 1.25rem; }
 .members { display: inline-block; margin: 0; padding: .35rem 1rem; border-radius: 999px; background: #eeecfa; color: #2b2370; font-size: 1rem; }
 .picture { aspect-ratio: 4 / 3; border-radius: 28px; overflow: hidden; background: #fff; box-shadow: 0 18px 44px rgb(43 35 112 / .16); }
 .scene { display: block; width: 100%; height: 100%; }
 .own { display: grid; place-items: center; padding: 2rem; }
 .logo-img { max-width: 100%; max-height: 100%; min-height: 0; object-fit: contain; display: block; }
 .panel { margin-top: 3rem; padding: 2rem; border: 1px solid #e2e0ee; border-radius: 28px; background: #fff; display: flex; align-items: center; justify-content: space-between; gap: 1.5rem 2.5rem; }
 .panel-text { min-width: 0; }
 h2 { font-size: 1.5rem; margin: 0 0 .4rem; }
 .join-text { white-space: pre-wrap; overflow-wrap: anywhere; margin: 0; }
 .big { flex: none; min-height: 52px; padding: .6rem 1.75rem; border-radius: 26px; font-size: 1.1rem; }
 footer { border-top: 1px solid #e2e0ee; }
 footer > div { max-width: 68rem; margin: 0 auto; padding: 1.5rem 1.25rem 2.5rem; }
 footer p { margin: .5rem 0 0; }
 .vtn summary { cursor: pointer; }
 .vtn code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
 .vtn .full { word-break: break-all; margin: .75rem 0; }
 @media (max-width: 760px) {
  main { padding-top: 1.25rem; padding-bottom: 2.5rem; }
  .hero { grid-template-columns: 1fr; gap: 1.75rem; }
  .picture { order: -1; aspect-ratio: 16 / 10; border-radius: 22px; }
  .own { padding: 1.25rem; }
  .panel { flex-direction: column; align-items: stretch; margin-top: 2.25rem; padding: 1.5rem; border-radius: 22px; }
 }
</style>
<script src="/landing.js" defer></script>
</head>
<body>
<header class="bar"><div>
  <span class="name">${esc(title)}</span>
  <a class="cta" href="/link">Log in</a>
</div></header>
<main>
  <section class="hero">
    <div>
      <h1>${cfg.hideName ? 'Welcome' : esc(cfg.orgName)}</h1>
      ${desc}
      ${members}
    </div>
    ${picture}
  </section>
  ${joinPanel(cfg)}
</main>
<footer><div>
  ${vtnBlock}
  <p>${esc(cfg.hideName ? 'This organization' : cfg.orgName)} runs on CoActOS. Your identity stays on your phone: “Log in” pairs this browser with the app.</p>
</div></footer>
</body>
</html>`;
}
