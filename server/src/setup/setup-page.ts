/** The operator-facing setup page (static HTML + a little JS; no build step). */
import { createHash } from 'node:crypto';
import { PUBLIC_ICON, PUBLIC_STYLE } from '../public-style.js';

const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

const STYLE = `${PUBLIC_STYLE}
  main { max-width: 520px; }
  p.lead { color: #5a5675; margin: 0 0 24px; }
  .card { background: #fff; border: 1px solid #e2e0ee; border-radius: 18px; padding: 22px; }
  label { display: block; font-weight: 600; font-size: 15px; margin: 14px 0 6px; }
  input { width: 100%; font: inherit; min-height: 48px; padding: 10px 14px; border-radius: 14px; border: 1px solid #b9b5d3; background: #fff; color: #1f1b3a; }
  button { margin-top: 18px; width: 100%; min-height: 44px; font: inherit; font-weight: 600; padding: 8px 20px; border: 0; border-radius: 22px; background: #5146c4; color: #fff; cursor: pointer; }
  .err { color: #b81f45; margin-top: 12px; min-height: 1.5em; } .ok { color: #1d5a0b; font-weight: 600; }
  .qr { background: #fff; border-radius: 14px; padding: 12px; max-width: 280px; margin: 16px auto; } .qr svg { display: block; width: 100%; height: auto; }
  code { word-break: break-all; font-size: 13px; color: #5a5675; } ol { padding-left: 20px; }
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
${PUBLIC_ICON}<style>${STYLE}</style></head><body><main>${body}</main></body></html>`;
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

// (The organization landing page is rendered server-side by src/directory/org-landing-page.ts.)
