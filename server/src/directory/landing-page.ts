/**
 * The landing page a Space gets from the directory: `/s/<space-did>`.
 *
 * Server-rendered, deliberately: a link to a Space must work for anyone — a person who
 * has never opened the app, a search engine, another instance's directory — and it must
 * not depend on the app bundle. It shows what the Space itself signed (name, kind,
 * purpose, how many members, and how one may join) and points into the app to actually
 * ask. It is an index page: it grants nothing.
 */
import type { SpaceListingView } from './space-directory-service.js';

const esc = (s: unknown): string => String(s ?? '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

/** How this Space may be joined, in words. */
function joinLine(view: SpaceListingView): string {
  if (view.join.mode === 'petition') {
    const n = view.join.minApprovals ?? 3;
    return `Open to petitions: <strong>${n}</strong> member${n === 1 ? '' : 's'} of this Space must endorse a petition to admit someone.`;
  }
  return 'Invitation only: a member of this Space has to invite you.';
}

export function renderNotListedPage(domain: string): string {
  return `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>No Space listed here</title>
<style>body { font: 16px/1.55 system-ui, sans-serif; margin: 0; padding: 3rem 1.25rem; } main { max-width: 40rem; margin: 0 auto; }</style>
</head>
<body><main>
  <h1>No Space is listed at that address</h1>
  <p>A Space appears here only after it chooses to be listed, and this address is not on
  the list at <strong>${esc(domain)}</strong>. It may have withdrawn its listing, or the
  address may be mistyped.</p>
  <p><a href="/directory">Browse the public directory</a>.</p>
</main></body>
</html>`;
}

/** The landing page itself: what the Space signed, plus how one may ask to join. */
export function renderLandingPage(view: SpaceListingView): string {
  const title = esc(view.title);
  const join = view.join.mode === 'petition'
    ? `<p class="join"><a class="cta" href="/space/${encodeURIComponent(view.circleId)}">Ask to join</a> <span class="hint">${joinLine(view)}</span></p>`
    : `<p class="join"><span class="hint">${joinLine(view)}</span></p>`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<meta name="description" content="${esc(view.purpose).slice(0, 200)}">
<style>
 :root { color-scheme: light dark; }
 body { font: 16px/1.55 system-ui, -apple-system, Segoe UI, sans-serif; margin: 0; padding: 2.5rem 1.25rem;
        display: flex; justify-content: center; }
 main { max-width: 44rem; width: 100%; }
 h1 { font-size: 1.9rem; margin: 0 0 .25rem; }
 .kind { text-transform: uppercase; letter-spacing: .08em; font-size: .72rem; opacity: .6; }
 .purpose { margin: 1rem 0 1.5rem; white-space: pre-wrap; }
 .join { margin: 1.5rem 0 0; display: flex; gap: .75rem; align-items: center; flex-wrap: wrap; }
 .cta { display: inline-block; padding: .6rem 1.1rem; border-radius: .5rem; background: #2563eb; color: #fff;
        text-decoration: none; font-weight: 600; }
 .hint { font-size: .9rem; opacity: .8; }
 dl { display: grid; grid-template-columns: max-content 1fr; gap: .35rem 1rem; margin: 2rem 0 0; font-size: .9rem; }
 dt { opacity: .6; } dd { margin: 0; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; word-break: break-all; }
 footer { margin-top: 2.5rem; font-size: .8rem; opacity: .6; }
</style>
</head>
<body>
<main>
  <p class="kind">${esc(view.kind)} · Space</p>
  <h1>${title}</h1>
  <p class="purpose">${esc(view.purpose) || '<em>No purpose given yet.</em>'}</p>
  <p>${view.memberCount} member${view.memberCount === 1 ? '' : 's'} on ${esc(new URL(view.instance).host)}.</p>
  ${join}
  <details>
    <summary>How this listing can be trusted</summary>
    <p class="hint">The Space itself signed this listing with its own community key, so
    anyone can check that the Space published it. The directory holds no authority:
    membership is decided by the Space, never here.</p>
    <dl>
      <dt>Space</dt><dd>${esc(view.did)}</dd>
      <dt>Signed by</dt><dd>${esc(view.signerDid)}</dd>
      <dt>Instance</dt><dd>${esc(view.instance)}</dd>
      <dt>Listed</dt><dd>${esc(view.listedAt)}</dd>
    </dl>
  </details>
  <footer>This page is an index entry published by the Space. Joining is decided inside the Space. <a href="/directory">Browse all Spaces</a>.</footer>
</main>
</body>
</html>`;
}


/** The public directory: this instance's listed Spaces, as a page anyone can read (P10). */
export function renderDirectoryPage(input: { orgName: string; vtnDid: string | null; domain: string; spaces: SpaceListingView[] }): string {
  const items = input.spaces.map((s) => {
    const n = s.join.minApprovals ?? 3;
    const join = s.join.mode === 'petition'
      ? `Petition to join · ${n} member${n === 1 ? '' : 's'} must endorse`
      : 'Invitation only';
    return `    <a class="space" href="/s/${encodeURIComponent(s.circleId)}">
` +
           `      <span class="title">${esc(s.title)}</span>
` +
           `      <span class="meta">${esc(s.kind)} · ${s.memberCount} member${s.memberCount === 1 ? '' : 's'}</span>
` +
           `      <span class="purpose">${esc(s.purpose) || '<em>No purpose given yet.</em>'}</span>
` +
           `      <span class="join">${join}</span>
    </a>`;
  }).join('\n');
  const list = input.spaces.length
    ? `  <section class="grid">${items}</section>`
    : '  <p class="empty">No Spaces are listed yet. A Space appears here only after it chooses to be listed.</p>';
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(input.orgName)} — Spaces</title>
<meta name="description" content="The public Spaces of ${esc(input.orgName)} on CoActOS.">
<style>
 :root { color-scheme: light dark; }
 body { font: 16px/1.5 system-ui, -apple-system, Segoe UI, sans-serif; margin: 0; padding: 2.5rem 1.25rem;
        display: flex; justify-content: center; color: #1f2328; background: #fff; }
 @media (prefers-color-scheme: dark) { body { color: #e6edf3; background: #0d1117; } }
 .space { border-color: #d0d7de; }
 @media (prefers-color-scheme: dark) { .space { border-color: #30363d; } }
 main { max-width: 44rem; width: 100%; }
 h1 { font-size: 1.9rem; margin: 0 0 .4rem; }
 .lead { opacity: .8; margin: 0 0 1rem; }
 .vtn { font-size: .85rem; opacity: .7; margin: 0 0 1.5rem; word-break: break-all; }
 .vtn code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
 .grid { display: grid; gap: .9rem; }
 .space { display: block; padding: 1rem 1.1rem; border: 1px solid; border-radius: .75rem; text-decoration: none; color: inherit; }
 .space:hover { border-color: #2563eb; }
 .title { display: block; font-size: 1.15rem; font-weight: 700; margin-bottom: .15rem; }
 .meta { display: block; font-size: .8rem; opacity: .6; text-transform: uppercase; letter-spacing: .05em; }
 .purpose { display: block; margin: .45rem 0; opacity: .9; }
 .join { font-size: .85rem; opacity: .75; }
 .empty { opacity: .7; }
 footer { margin-top: 2rem; font-size: .8rem; opacity: .6; }
 a { color: #2563eb; }
</style>
</head>
<body>
<main>
  <h1>${esc(input.orgName)}</h1>
  <p class="lead">The public Spaces of this organization's trust network.</p>
  ${input.vtnDid ? `<p class="vtn">VTN <code>${esc(input.vtnDid)}</code></p>` : ''}
  ${list}
  <footer>Each listing is signed by the Space itself, so anyone can check it. The directory is an index, never an authority.</footer>
</main>
</body>
</html>`;
}
