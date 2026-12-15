/** The organization landing page, server-rendered so the domain works for anyone. */
import type { OrgLandingConfig } from './org-landing-service.js';

const esc = (s: unknown): string => String(s ?? '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

/** A DID as "did:peer:4" plus the first few characters, so it never reads as a wall of text. */
function shortDid(did: string): string {
  const head = 'did:peer:4';
  const rest = did.startsWith(head) ? did.slice(head.length) : did;
  return `${head}${rest.slice(0, 6)}…`;
}

export function renderOrgLandingPage(cfg: OrgLandingConfig): string {
  const title = cfg.hideName ? cfg.domain : cfg.orgName;
  const h1 = cfg.hideName ? '' : `<h1>${esc(cfg.orgName)}</h1>`;
  const desc = !cfg.hideDescription && cfg.description
    ? `<p class="desc">${esc(cfg.description)}</p>`
    : '';

  const joinButton = cfg.joinButton === 'join'
    ? '<p class="join"><a class="cta" href="/join">Join this organization</a></p>'
    : cfg.joinButton === 'apply'
      ? '<p class="join"><a class="cta" href="/apply">Apply to join</a></p>'
      : '';
  const joinText = cfg.joinText ? `<p class="join-text">${esc(cfg.joinText)}</p>` : '';
  const orgLabel = esc(cfg.hideName ? 'This organization' : cfg.orgName);
  const vtnBlock = cfg.vtnDid
    ? `<details class="vtn">
      <summary>Organization identity <code>${esc(shortDid(cfg.vtnDid))}</code> <span class="hint">show / copy the full ID</span></summary>
      <p class="full"><code id="vtn-did">${esc(cfg.vtnDid)}</code></p>
      <button type="button" class="copy" data-copy="vtn-did">Copy</button>
    </details>`
    : '';
  const members = cfg.showMembers ? `<p class="members">Number of members: <strong>${cfg.memberCount}</strong></p>` : '';
  const logoImg = cfg.logoUrl ? `<img class="logo-img" src="${esc(cfg.logoUrl)}" alt="Organization logo">` : '';
  // Description on the left (~2/3) and logo on the right (~1/3); full width when there is no logo.
  const hero = cfg.logoUrl
    ? `<div class="hero">\n      <div class="hero-text">${desc}${members}</div>\n      <div class="hero-logo">${logoImg}</div>\n    </div>`
    : `${desc}${members}`;

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(cfg.hideDescription ? '' : cfg.description).slice(0, 200)}">
<style>
 :root { color-scheme: light dark; }
 body { font: 16px/1.55 system-ui, -apple-system, Segoe UI, sans-serif; margin: 0; padding: 4rem 1.25rem;
        display: flex; justify-content: center; color: #1f2328; background: #fff; }
 @media (prefers-color-scheme: dark) { body { color: #e6edf3; background: #0d1117; } }
 main { max-width: 44rem; width: 100%; }
 h1 { font-size: 2.1rem; margin: 0 0 .4rem; }
 .hero { display: flex; gap: 1.5rem; align-items: flex-start; }
  .hero-text { flex: 2; min-width: 0; }
  .hero-logo { flex: 1; min-width: 0; }
  .logo-img { max-width: 100%; height: auto; max-height: 160px; object-fit: contain; display: block; margin-left: auto; }
  @media (max-width: 560px) { .hero { flex-direction: column; } .logo-img { margin-left: 0; } }
  .desc { white-space: pre-wrap; margin: .5rem 0 1.25rem; opacity: .92; }
  .members { margin: .5rem 0 1.25rem; }
 .join-text { white-space: pre-wrap; margin: 1.5rem 0 .25rem; }
 .join { margin: .25rem 0 1.5rem; display: flex; gap: .75rem; align-items: center; flex-wrap: wrap; }
 .cta { display: inline-block; padding: .65rem 1.15rem; border-radius: .5rem; background: #2563eb; color: #fff;
        text-decoration: none; font-weight: 600; }
 .hint { font-size: .9rem; opacity: .8; }
 .actions { margin-top: 2rem; display: flex; gap: .75rem; align-items: center; flex-wrap: wrap; }
 .actions .secondary { background: transparent; color: inherit; border: 1px solid #d0d7de; }
 @media (prefers-color-scheme: dark) { .actions .secondary { border-color: #30363d; } }
 footer { margin-top: 2.5rem; font-size: .8rem; opacity: .6; }
 .vtn { margin: .75rem 0 1.25rem; }
  .vtn summary { cursor: pointer; }
  .vtn code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
  .vtn .full { word-break: break-all; }
  .vtn .hint { font-size: .8rem; opacity: .8; }
  .vtn .copy { margin-top: .4rem; background: transparent; color: inherit; border: 1px solid #d0d7de;
               border-radius: .4rem; padding: .3rem .6rem; cursor: pointer; }
  @media (prefers-color-scheme: dark) { .vtn .copy { border-color: #30363d; } }
  a { color: #2563eb; }
</style>
<script src="/landing.js" defer></script>
</head>
<body>
<main>
  ${h1}
  ${hero}
  ${joinText}
  ${joinButton}
  <div class="actions">
    <a class="cta" href="/link">Log in</a>
  </div>
  <footer>
    ${vtnBlock}
    <p>${orgLabel} runs on CoActOS. Your identity stays on your phone — “Log in” pairs this browser with the app.</p>
  </footer>
</main>
</body>
</html>`;
}