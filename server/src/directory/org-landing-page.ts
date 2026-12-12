/** The organization landing page, server-rendered so the domain works for anyone. */
import type { OrgLandingConfig } from './org-landing-service.js';

const esc = (s: unknown): string => String(s ?? '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

/** Only http(s), the app's own scheme, or a same-site path is a safe href to link to. */
function safeHref(u: string): string | null {
  const v = u.trim();
  if (!v) return null;
  if (/^(https?:\/\/|coactos:)/i.test(v) || v.startsWith('/')) return v;
  return null;
}

export function renderOrgLandingPage(cfg: OrgLandingConfig): string {
  const title = cfg.hideName ? cfg.domain : cfg.orgName;
  const h1 = cfg.hideName ? '' : `<h1>${esc(cfg.orgName)}</h1>`;
  const desc = !cfg.hideDescription && cfg.description
    ? `<p class="desc">${esc(cfg.description)}</p>`
    : '';

  const buttonLabel = cfg.joinButton === 'apply' ? 'Apply to join' : 'Join this organization';
  const joinHref = cfg.joinButton !== 'none' ? safeHref(cfg.joinUrl) : null;
  const joinButton = cfg.joinButton !== 'none'
    ? (joinHref
        ? `<p class="join"><a class="cta" href="${esc(joinHref)}"${/^https?:/i.test(joinHref) ? ' rel="noopener noreferrer"' : ''}>${buttonLabel}</a></p>`
        : `<p class="join"><span class="hint">${buttonLabel}</span></p>`)
    : '';
  const joinText = cfg.joinText ? `<p class="join-text">${esc(cfg.joinText)}</p>` : '';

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
 .desc { white-space: pre-wrap; margin: .5rem 0 1.25rem; opacity: .92; }
 .join-text { white-space: pre-wrap; margin: 1.5rem 0 .25rem; }
 .join { margin: .25rem 0 1.5rem; display: flex; gap: .75rem; align-items: center; flex-wrap: wrap; }
 .cta { display: inline-block; padding: .65rem 1.15rem; border-radius: .5rem; background: #2563eb; color: #fff;
        text-decoration: none; font-weight: 600; }
 .hint { font-size: .9rem; opacity: .8; }
 .actions { margin-top: 2rem; display: flex; gap: .75rem; align-items: center; flex-wrap: wrap; }
 .actions .secondary { background: transparent; color: inherit; border: 1px solid #d0d7de; }
 @media (prefers-color-scheme: dark) { .actions .secondary { border-color: #30363d; } }
 footer { margin-top: 2.5rem; font-size: .8rem; opacity: .6; }
 a { color: #2563eb; }
</style>
</head>
<body>
<main>
  ${h1}
  ${desc}
  ${joinText}
  ${joinButton}
  <div class="actions">
    <a class="cta" href="/link">Log in</a>
    <a class="cta secondary" href="/directory">Browse public Spaces</a>
  </div>
  <footer>${esc(cfg.hideName ? 'This organization' : cfg.orgName)} runs on CoActOS. Your identity stays on your phone — “Log in” pairs this browser with the app.</footer>
</main>
</body>
</html>`;
}