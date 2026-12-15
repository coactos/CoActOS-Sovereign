/** Human-readable HTML for the directory index. */
function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export function renderIndex(orgs: Array<{ orgName: string; domain: string; publicUrl: string }>, version: string): string {
  const items = orgs.length
    ? orgs.map((o) => `<li><a href="${esc(o.publicUrl)}">${esc(o.orgName)}</a><span> &middot; ${esc(o.domain)}</span></li>`).join('\n')
    : '<li>No organizations listed yet.</li>';
  return `<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>CoActOS directory</title>
<style>body{font-family:system-ui,sans-serif;max-width:40rem;margin:2rem auto;padding:0 1rem;line-height:1.5}li{margin:.4rem 0}span,a{color:#555}a{color:#06c}</style></head>
<body><h1>CoActOS directory</h1><p>Organizations that have opted in to be listed publicly.</p><ul>${items}</ul>
<p><small>CoActOS ${esc(version)} &middot; this directory is an index, not an authority.</small></p></body></html>`;
}