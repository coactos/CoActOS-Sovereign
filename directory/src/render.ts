/** Human-readable HTML for the directory index. */
function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\"/g, '&quot;');
}

function truncate(s: string, n: number): string {
  return s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s;
}

interface DirectoryPanel {
  orgName: string;
  domain: string;
  publicUrl: string;
  description?: string;
  joinButton?: string;
  logoUrl?: string;
}

export function renderIndex(orgs: DirectoryPanel[], version: string): string {
  const items = orgs.length
    ? orgs.map((o) => {
      const logo = o.logoUrl
        ? `<img src="${esc(o.logoUrl)}" width="100" height="100" alt="" style="width:100px;height:100px;object-fit:contain;border-radius:8px;display:block;margin-bottom:.6rem">`
        : '';
      const desc = o.description ? `<p class="desc">${esc(truncate(o.description, 150))}</p>` : '';
      const button = o.joinButton === 'join'
        ? `<a class="btn" href="${esc(o.publicUrl)}/join">Join</a>`
        : o.joinButton === 'apply'
          ? `<a class="btn" href="${esc(o.publicUrl)}/apply">Apply</a>`
          : '';
      return `<li class="card">${logo}<div><a class="name" href="${esc(o.publicUrl)}">${esc(o.orgName)}</a><div class="domain">${esc(o.domain)}</div>${desc}${button}</div></li>`;
    }).join('\n')
    : '<li class="empty">No organizations listed yet.</li>';
  return `<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>CoActOS directory</title>
<style>body{font-family:system-ui,sans-serif;max-width:52rem;margin:2rem auto;padding:0 1rem;line-height:1.5;color:#111}ul{list-style:none;padding:0;display:grid;grid-template-columns:repeat(auto-fill,minmax(15rem,1fr));gap:1rem}.card{border:1px solid #e3e3e3;border-radius:10px;padding:1rem;display:flex;flex-direction:column;gap:.4rem}.name{font-weight:600;font-size:1.05rem;color:#06c;text-decoration:none}.domain{font-size:.78rem;color:#777}.desc{font-size:.9rem;color:#333}.btn{display:inline-block;margin-top:.4rem;padding:.4rem .9rem;background:#06c;color:#fff;border-radius:6px;text-decoration:none;align-self:flex-start}.empty{color:#777}</style></head>
<body><h1>CoActOS directory</h1><p>Organizations that have opted in to be listed publicly.</p><ul>${items}</ul>
<p><small>CoActOS ${esc(version)} &middot; this directory is an index, not an authority.</small></p></body></html>`;
}
