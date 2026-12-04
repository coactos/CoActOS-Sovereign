/** The operator-facing setup page (static HTML + a little JS; no build step). */
import { createHash } from 'node:crypto';

const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

const STYLE = `
  :root { color-scheme: light dark; --fg:#1f2328; --muted:#59636e; --bg:#fff; --card:#f6f8fa; --accent:#0969da; --ok:#1a7f37; --err:#cf222e; }
  @media (prefers-color-scheme: dark) { :root { --fg:#e6edf3; --muted:#9198a1; --bg:#0d1117; --card:#161b22; --accent:#4493f8; --ok:#3fb950; --err:#f85149; } }
  * { box-sizing: border-box; }
  body { margin:0; font:16px/1.5 system-ui,-apple-system,Segoe UI,sans-serif; color:var(--fg); background:var(--bg); }
  main { max-width:520px; margin:0 auto; padding:48px 16px; }
  h1 { font-size:24px; margin:0 0 4px; } p.lead { color:var(--muted); margin:0 0 24px; }
  .card { background:var(--card); border-radius:12px; padding:20px; }
  label { display:block; font-weight:600; font-size:14px; margin:12px 0 4px; }
  input { width:100%; font:inherit; padding:10px 12px; border-radius:8px; border:1px solid var(--muted); background:var(--bg); color:var(--fg); }
  button { margin-top:16px; width:100%; font:inherit; font-weight:600; padding:10px; border:0; border-radius:8px; background:var(--accent); color:#fff; cursor:pointer; }
  .err { color:var(--err); margin-top:12px; min-height:1.5em; } .ok { color:var(--ok); font-weight:600; }
  .qr { background:#fff; border-radius:8px; padding:12px; max-width:280px; margin:16px auto; } .qr svg { display:block; width:100%; height:auto; }
  code { word-break:break-all; font-size:12px; color:var(--muted); } ol { padding-left:20px; }
`;

/** The setup page's only script, allowed by its hash in the Content-Security-Policy. */
const SETUP_SCRIPT = `const $ = (id) => document.getElementById(id);
$('start').addEventListener('submit', async (e) => {
  e.preventDefault(); $('err').textContent = '';
  const r = await fetch('/setup/start', { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ setupCode: $('code').value, orgName: $('org').value }) });
  const j = await r.json();
  if (!r.ok) { $('err').textContent = j.error || 'Something went wrong.'; return; }
  $('step1').hidden = true; $('step2').hidden = false;
  $('qr').innerHTML = j.qrSvg; $('link').textContent = j.enrollUrl;
  const poll = setInterval(async () => {
    const s = await (await fetch('/setup/status?token=' + encodeURIComponent(j.token))).json();
    if (s.completed) { clearInterval(poll); $('step2').hidden = true; $('done').hidden = false;
      $('doneMsg').textContent = s.orgName + ' is set up. You can close this page.'; }
    else if (s.expired) { clearInterval(poll); $('waiting').textContent = 'This code expired. Reload the page to start again.'; }
  }, 2000);
});
`;
export const SETUP_SCRIPT_HASH = `'sha256-${createHash('sha256').update(SETUP_SCRIPT).digest('base64')}'`;

function page(title: string, body: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title>
<style>${STYLE}</style></head><body><main>${body}</main></body></html>`;
}

export function setupPage(domain: string): string {
  return page('Set up CoActOS', `
<h1>Set up this CoActOS instance</h1>
<p class="lead">${esc(domain)}</p>
<div class="card" id="step1">
  <form id="start">
    <label for="code">Setup code</label>
    <input id="code" name="code" autocomplete="off" autocapitalize="characters" placeholder="XXXXX-XXXXX-XXXXX-XXXXX" required>
    <label for="org">Organization name</label>
    <input id="org" name="org" maxlength="120" required>
    <button type="submit">Continue</button>
    <div class="err" id="err" role="alert"></div>
  </form>
  <p style="font-size:14px;color:var(--muted);margin-bottom:0">Find the setup code in the server log:
  <code>docker compose logs app | grep "Setup code"</code></p>
</div>
<div class="card" id="step2" hidden>
  <ol>
    <li>Open the CoActOS app on your phone.</li>
    <li>Choose <b>Set up an organization</b> and scan this code.</li>
    <li>Approve with your identity. You become the organization's founding admin.</li>
  </ol>
  <div class="qr" id="qr"></div>
  <p style="text-align:center"><code id="link"></code></p>
  <p id="waiting" style="text-align:center;color:var(--muted)">Waiting for your phone…</p>
</div>
<div class="card" id="done" hidden><p class="ok" id="doneMsg"></p></div>
<script>${SETUP_SCRIPT}</script>`);
}

export function configuredPage(orgName: string): string {
  return page(orgName, `
<h1>${esc(orgName)}</h1>
<p class="lead">This organization runs on CoActOS.</p>
<div class="card"><p style="margin:0">Open the CoActOS app to join or sign in. <a href="/directory">Browse the public Spaces</a>.</p></div>`);
}
