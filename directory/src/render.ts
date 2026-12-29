/** Human-readable HTML for the directory index, in the look of the landing page (landing/index.html). */
function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function truncate(s: string, n: number): string {
  return s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s;
}

/** Listings come from anyone who signs one, so only web addresses may become links or pictures. */
function webUrl(s: unknown): string | null {
  if (typeof s !== 'string') return null;
  try {
    const u = new URL(s);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.href.replace(/\/+$/, '') : null;
  } catch {
    return null;
  }
}

function initials(name: string): string {
  const words = name.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  return words.slice(0, 2).map((w) => [...w][0].toUpperCase()).join('') || '?';
}

export interface DirectoryPanel {
  orgName: string;
  domain: string;
  publicUrl: string;
  description?: string;
  joinButton?: string;
  logoUrl?: string;
  /** Absent when the organization keeps it to itself, or runs a server that doesn't send it yet. */
  memberCount?: number;
}

function renderPanel(o: DirectoryPanel): string {
  const url = webUrl(o.publicUrl);
  const logo = webUrl(o.logoUrl);
  const short = esc(initials(o.orgName));
  // A picture that doesn't load gives way to the initials.
  const picture = logo
    ? `<div class="pic"><img src="${esc(logo)}" alt="" width="96" height="96" loading="lazy" referrerpolicy="no-referrer" data-i="${short}" onerror="this.parentNode.classList.add('letters');this.parentNode.textContent=this.dataset.i"></div>`
    : `<div class="pic letters" aria-hidden="true">${short}</div>`;
  const name = url ? `<a href="${esc(url)}">${esc(o.orgName)}</a>` : esc(o.orgName);
  const n = o.memberCount;
  const members = typeof n === 'number' && Number.isSafeInteger(n) && n >= 0
    ? `<span class="members">${n.toLocaleString('en')} member${n === 1 ? '' : 's'}</span>` : '';
  const desc = typeof o.description === 'string' && o.description
    ? `<p class="desc">${esc(truncate(o.description, 200))}</p>` : '';
  const label = o.joinButton === 'join' ? 'Join' : o.joinButton === 'apply' ? 'Apply' : '';
  const button = url && label
    ? `<a class="btn" href="${esc(url)}/${o.joinButton}" aria-label="${label}: ${esc(o.orgName)}">${label}</a>` : '';
  return `<li class="org">${picture}<div class="text"><h2>${name}</h2><p class="meta"><span>${esc(o.domain)}</span>${members}</p>${desc}</div>${button}</li>`;
}

const STYLE = `
:root{color-scheme:light;--violet:#5146c4;--deep:#2b2370;--ink:#1f1b3a;--soft:#5a5675;--line:#e2e0ee;--green:#7ed957;--orange:#ff8c1a}
*{box-sizing:border-box;min-width:0}
body{margin:0;min-height:100vh;display:flex;flex-direction:column;background:#f8f7fc;color:var(--ink);font:17px/1.55 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
h1,h2{font-family:ui-rounded,"SF Pro Rounded",system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;line-height:1.2;margin:0;overflow-wrap:anywhere}
p{margin:0}
a{color:var(--violet)}
:focus-visible{outline:3px solid var(--orange);outline-offset:3px;border-radius:6px}
.in{width:100%;max-width:820px;margin:0 auto}
header{background:#fff;border-bottom:1px solid var(--line);padding:12px 20px}
header img{display:block;width:172px;height:auto}
.intro{background:var(--violet);color:#fff;padding:44px 20px}
h1{font-size:clamp(1.9rem,5vw,2.6rem);letter-spacing:-.02em}
.intro p{margin-top:10px;font-size:1.1rem;color:#e6e3ff}
main{flex:1;padding:32px 20px 56px}
ul{list-style:none;margin:0;padding:0;display:grid;gap:16px}
.org{display:flex;align-items:center;gap:22px;background:#fff;border:1px solid var(--line);border-radius:22px;padding:20px 24px}
.pic{flex:none;width:96px;height:96px;border-radius:18px;overflow:hidden;background:#fff}
.pic img{display:block;width:100%;height:100%;object-fit:contain}
.letters{display:grid;place-items:center;background:#eeecfa;color:var(--deep);font:700 2rem/1 ui-rounded,"SF Pro Rounded",system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
.text{flex:1}
h2{font-size:1.35rem}
h2 a{color:var(--deep);text-decoration:none}
h2 a:hover{text-decoration:underline}
.meta{display:flex;flex-wrap:wrap;align-items:center;gap:4px 12px;margin-top:4px;font-size:.95rem;color:var(--soft);overflow-wrap:anywhere}
.members{padding:1px 11px;border-radius:999px;background:#eeecfa;color:var(--deep)}
.desc{margin-top:8px;overflow-wrap:anywhere}
.btn{flex:none;min-width:104px;padding:11px 24px;border-radius:999px;background:var(--green);color:#17330a;font-weight:650;text-align:center;text-decoration:none}
.btn:hover{background:#93e570}
.empty{color:var(--soft)}
footer{border-top:1px solid var(--line);background:#fff;padding:24px 20px;font-size:.95rem;color:var(--soft)}
@media(max-width:600px){
  .intro{padding:32px 20px}
  main{padding-top:20px}
  .org{flex-wrap:wrap;align-items:flex-start;gap:16px;padding:18px}
  .pic{width:68px;height:68px;border-radius:14px}
  .letters{font-size:1.5rem}
  .text{flex:1 1 calc(100% - 84px)}
  .btn{width:100%}
}`;

export function renderIndex(orgs: DirectoryPanel[]): string {
  const items = orgs.length
    ? orgs.map(renderPanel).join('\n')
    : '<li class="empty">No organizations listed yet.</li>';
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>CoActOS directory</title>
<meta name="description" content="Organizations on CoActOS that have chosen to be listed publicly.">
<link rel="icon" href="/favicon.png" sizes="48x48">
<link rel="icon" href="/icon.png" sizes="512x512">
<link rel="apple-touch-icon" href="/icon.png">
<style>${STYLE}
</style>
</head>
<body>
<header><div class="in"><a href="https://sovereign.coactos.com/"><img src="/logo.png" alt="CoActOS" width="640" height="190"></a></div></header>
<div class="intro"><div class="in"><h1>Directory</h1><p>Organizations on CoActOS that have chosen to be listed publicly.</p></div></div>
<main><div class="in"><ul>
${items}
</ul></div></main>
<footer><div class="in">Each organization signs its own listing. This directory only shows them; joining is decided by the organization.</div></footer>
</body>
</html>`;
}
