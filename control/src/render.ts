/** Human-readable HTML for the control-plane dashboard. */

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

interface DashboardRow {
  domain: string;
  status: string;
  port: number;
  version: string;
  org_name: string;
  owner_email: string;
  vtn_did: string | null;
  usage: Record<string, unknown> | null;
}

interface SignupRow {
  id: string;
  orgName: string;
  slug: string;
  email: string;
  emailVerified: boolean;
  requestedAt: number;
}

export function renderDashboard(tenants: DashboardRow[], publicUrl = '', signups: SignupRow[] = []): string {
  const rows = tenants.length
    ? tenants.map((t) => {
      const usage = t.usage
        ? Object.entries(t.usage).map(([k, v]) => `${esc(k)}=${esc(String(v))}`).join(' ')
        : '—';
      const claim = t.status === 'pending_claim'
        ? `<a href="${esc(publicUrl)}/claim?domain=${encodeURIComponent(t.domain)}">claim</a>`
        : '—';
      const del = `<button data-del="${esc(t.domain)}" style="color:#b00">delete</button>`;
      return `<tr><td>${esc(t.domain)}</td><td>${esc(t.status)}</td><td>${t.port}</td><td>${esc(t.version)}</td><td>${esc(t.org_name)}</td><td>${esc(t.owner_email)}</td><td>${t.vtn_did ? 'claimed' : '—'}</td><td>${usage}</td><td>${claim} ${del}</td></tr>`;
    }).join('\n')
    : '<tr><td colspan="9">No tenants yet.</td></tr>';

  const signupRows = signups.length
    ? signups.map((s) => {
      const approve = `<button data-approve="${esc(s.id)}">approve</button>`;
      const reject = `<button data-reject="${esc(s.id)}">reject</button>`;
      return `<tr><td>${esc(s.orgName)}</td><td>${esc(s.slug)}.coactos.com</td><td>${esc(s.email)}</td><td>${s.emailVerified ? 'yes' : 'no'}</td><td>${approve} ${reject}</td></tr>`;
    }).join('\n')
    : '<tr><td colspan="5">No pending signups.</td></tr>';

  return `<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>CoActOS hosting</title>
<style>body{font-family:system-ui,sans-serif;max-width:64rem;margin:2rem auto;padding:0 1rem;line-height:1.5}table{border-collapse:collapse;width:100%;font-size:.9rem;margin-bottom:2rem}td,th{border-bottom:1px solid #e3e3e3;padding:.4rem .5rem;text-align:left;vertical-align:top}button{border:1px solid #b00;background:#fff;color:#b00;border-radius:4px;cursor:pointer;padding:0 .4rem}a{color:#06c}</style></head>
<body><h1>CoActOS hosting</h1>
<h2>Pending signups</h2>
<table><thead><tr><th>Org</th><th>Address</th><th>Email</th><th>Verified</th><th>Actions</th></tr></thead><tbody>${signupRows}</tbody></table>
<h2>Instances</h2>
<table><thead><tr><th>Domain</th><th>Status</th><th>Port</th><th>Version</th><th>Org</th><th>Owner</th><th>Identity</th><th>Usage</th><th>Actions</th></tr></thead><tbody>${rows}</tbody></table>
<script>
function act(id, path) {
  fetch('/api/v1/signups/' + encodeURIComponent(id) + path, { method: 'POST' })
    .then(function (r) { if (r.ok) location.reload(); else alert('Action failed (' + r.status + ')'); })
    .catch(function () { alert('Request failed'); });
}
document.querySelectorAll('[data-approve]').forEach(function (b) {
  b.addEventListener('click', function () { if (confirm('Approve this signup and provision it?')) act(b.getAttribute('data-approve'), '/approve'); });
});
document.querySelectorAll('[data-reject]').forEach(function (b) {
  b.addEventListener('click', function () { if (confirm('Reject this signup?')) act(b.getAttribute('data-reject'), '/reject'); });
});
document.querySelectorAll('[data-del]').forEach(function (b) {
  b.addEventListener('click', function () {
    var d = b.getAttribute('data-del');
    if (!confirm('Delete ' + d + ' and wipe its data, containers and volumes?')) return;
    fetch('/api/v1/tenants/' + encodeURIComponent(d), { method: 'DELETE' })
      .then(function (r) { if (r.ok) location.reload(); else alert('Delete failed (' + r.status + ')'); })
      .catch(function () { alert('Delete request failed'); });
  });
});
</script></body></html>`;
}

export function renderLogin(): string {
  return `<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>CoActOS hosting — sign in</title>
<style>body{font-family:system-ui,sans-serif;max-width:24rem;margin:3rem auto;padding:0 1rem;line-height:1.6}input{width:100%;padding:.5rem;margin-top:.3rem;box-sizing:border-box}button{margin-top:1rem;padding:.6rem 1rem}#err{color:#b00;margin-top:.5rem}</style></head>
<body><h1>Sign in</h1><p>Enter the control-plane admin token.</p>
<form id="f"><input id="t" type="password" autocomplete="current-password" placeholder="Admin token" required /><button type="submit">Sign in</button></form>
<p id="err"></p>
<script>
document.getElementById('f').addEventListener('submit', function (e) {
  e.preventDefault();
  document.getElementById('err').textContent = '';
  fetch('/admin/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token: document.getElementById('t').value }) })
    .then(function (r) { if (r.ok) location.reload(); else document.getElementById('err').textContent = 'Invalid token.'; })
    .catch(function () { document.getElementById('err').textContent = 'Sign-in request failed.'; });
});
</script></body></html>`;
}
export function renderLanding(): string {
  return `<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Sovereign CoActOS</title>
<style>body{font-family:system-ui,sans-serif;max-width:40rem;margin:3rem auto;padding:0 1rem;line-height:1.6}h1{font-size:1.6rem}.cta{display:inline-block;margin-top:1rem;padding:.7rem 1.1rem;background:#06c;color:#fff;text-decoration:none;border-radius:6px}</style></head>
<body><h1>Sovereign CoActOS</h1>
<p>Self-hosted governance, decisions, teams and agreements on your own <code>.coactos.com</code> domain &mdash; with verifiable digital identity. Your organization&rsquo;s data stays yours.</p>
<p><a class="cta" href="/launch">Launch your organization</a></p></body></html>`;
}

export function renderWizard(): string {
  return `<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Launch your organization</title>
<style>body{font-family:system-ui,sans-serif;max-width:32rem;margin:3rem auto;padding:0 1rem;line-height:1.6}label{display:block;margin-top:1rem;font-weight:600}input{width:100%;padding:.5rem;margin-top:.3rem;box-sizing:border-box}button{margin-top:1rem;padding:.6rem 1rem}#result{margin-top:1rem}</style></head>
<body><h1>Launch your organization</h1>
<p>Choose a name and a <code>.coactos.com</code> address. Verify an email address, then claim the instance with the CoActOS app.</p>
<form id="f">
<label>Organization name<input name="orgName" required /></label>
<label>Your email<input name="email" type="email" required /></label>
<label>Address (optional)<input name="subdomain" placeholder="acme" /></label>
<button type="submit">Request access</button>
</form>
<div id="result"></div>
<script>
document.getElementById('f').addEventListener('submit', async (e) => {
  e.preventDefault();
  const r = document.getElementById('result');
  const fd = new FormData(e.target);
  const body = { orgName: fd.get('orgName'), email: fd.get('email'), subdomain: fd.get('subdomain') };
  const res = await fetch('/api/v1/signups', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const j = await res.json().catch(() => ({}));
  r.textContent = '';
  if (!res.ok) { r.textContent = j.error || ('Error ' + res.status); return; }
  r.appendChild(document.createTextNode('Check your email, or use this link: '));
  const a = document.createElement('a'); a.href = j.verifyUrl; a.textContent = 'verify now';
  r.appendChild(a);
});
</script></body></html>`;
}

export function renderVerified(): string {
  return `<!doctype html><html><head><meta charset="utf-8"><title>Email verified</title></head>
<body style="font-family:system-ui,sans-serif;max-width:32rem;margin:3rem auto;padding:0 1rem"><h1>Email verified</h1><p>Thanks &mdash; you&rsquo;re in the queue. We&rsquo;ll provision your organization and contact you when it&rsquo;s ready to claim.</p></body></html>`;
}
export function renderClaim(): string {
  return `<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Claim your organization</title>
<style>body{font-family:system-ui,sans-serif;max-width:32rem;margin:3rem auto;padding:0 1rem;line-height:1.6;text-align:center}#qr{display:inline-block;padding:1rem}#qr svg{width:200px;height:200px}.open{display:inline-block;margin-top:1rem;padding:.7rem 1.1rem;background:#06c;color:#fff;text-decoration:none;border-radius:6px}#err{color:#b00;margin-top:1rem}</style></head>
<body><h1>Claim your organization</h1>
<p id="domain"></p>
<div id="qr"></div>
<div id="status"></div>
<p><a class="open" id="open" href="#">Open in CoActOS</a></p>
<p id="err"></p>
<script>
var domain = new URLSearchParams(location.search).get('domain') || '';
if (!domain) { document.getElementById('domain').textContent = 'Missing domain.'; }
else {
  document.getElementById('domain').textContent = domain;
  fetch('/api/v1/claim', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ domain: domain }) })
    .then(function (res) { return res.json().then(function (j) { return { ok: res.ok, status: res.status, body: j }; }); })
    .then(function (r) {
      var err = document.getElementById('err');
      if (!r.ok) { err.textContent = r.body.error || ('Error ' + r.status); return; }
      if (r.body.qrSvg) document.getElementById('qr').innerHTML = r.body.qrSvg;
      document.getElementById('open').href = r.body.enrollUrl;
      var msg = 'Scan the QR with the CoActOS app, or tap Open.';
      if (r.body.expiresAt) msg = msg + ' This link stays valid for 15 minutes (until ' + new Date(r.body.expiresAt).toLocaleTimeString() + ').';
      document.getElementById('status').textContent = msg;
    })
    .catch(function (e) { document.getElementById('err').textContent = 'Failed to load the claim link: ' + e; });
}
</script></body></html>`;
}
