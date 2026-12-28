/** The control plane's pages, in the look of the CoActOS app. */
import type { AgentLimits, AgentOrg, AgentsView, ReportedAgent } from './agents.js';
import type { PasskeyView } from './auth.js';
import type { UpdateStep, UpdateView } from './updates.js';
import type { TenantView } from './types.js';

export function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

const STYLE = `
:root{--bg:#f8f7fc;--card:#fff;--fg:#1f1b3a;--muted:#5a5675;--border:#e2e0ee;--accent:#5146c4;--deep:#2b2370;--tint:#eeecfa;--danger:#b81f45;--danger-tint:#fdebf0;--ok:#1d5a0b;--ok-tint:#e9f8e1;--warm:#8a4300;--warm-tint:#fff1e2}
*{box-sizing:border-box}[hidden]{display:none!important}
body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
main{max-width:30rem;margin:0 auto;padding:3rem 1.25rem}main.wide{max-width:60rem;padding-top:1.5rem}
h1,h2,h3{font-family:ui-rounded,"SF Pro Rounded",system-ui,sans-serif;color:var(--deep);line-height:1.25}
h1{font-size:1.75rem;margin:0 0 .75rem}h2{font-size:1.3rem;margin:2.5rem 0 .75rem}h3{font-size:1.05rem;margin:0;color:var(--fg)}
p{margin:.25rem 0 .75rem;overflow-wrap:anywhere}.muted{color:var(--muted)}.small{font-size:.9rem}a{color:var(--accent)}
.card{background:var(--card);border:1px solid var(--border);border-radius:16px;padding:1rem 1.25rem;margin:0 0 .75rem}
.top,.row{display:flex;flex-wrap:wrap;align-items:center;gap:.5rem .75rem}.top{justify-content:space-between}.grow{flex:1 1 16rem;min-width:0;overflow-wrap:anywhere}
.badge{font-size:.8rem;font-weight:600;border-radius:99px;padding:.15rem .65rem;background:var(--tint);color:var(--accent)}
.badge.ok{background:var(--ok-tint);color:var(--ok)}.badge.warm{background:var(--warm-tint);color:var(--warm)}.badge.danger{background:var(--danger-tint);color:var(--danger)}
button,.btn{display:inline-flex;align-items:center;justify-content:center;min-height:44px;padding:0 1.25rem;border-radius:99px;border:1.5px solid var(--accent);background:var(--card);color:var(--accent);font-family:inherit;font-size:1rem;font-weight:600;line-height:1;text-decoration:none;cursor:pointer}
button.main,.btn.main{background:var(--accent);color:#fff}button.danger{border-color:var(--danger);color:var(--danger)}button.quiet{border-color:transparent;background:var(--tint);color:var(--deep)}
button:disabled{opacity:.5;cursor:default}button.sm{min-height:36px;font-size:.9rem;padding:0 1rem}
:focus-visible{outline:3px solid var(--accent);outline-offset:2px}
label{display:block;font-weight:600;margin:1rem 0 0}label .muted{font-weight:400}
input{width:100%;min-height:44px;margin-top:.3rem;padding:.5rem .8rem;border:1px solid #b9b4d6;border-radius:12px;background:#fff;color:inherit;font:inherit}
.err{color:var(--danger);min-height:1.5rem;margin:.75rem 0 0}
table{width:100%;border-collapse:collapse;font-size:.95rem;margin-top:.5rem}td,th{text-align:left;vertical-align:top;padding:.4rem .75rem .4rem 0;border-top:1px solid var(--border)}th{color:var(--muted);font-weight:500;border:0}
.scroll{overflow-x:auto}pre{white-space:pre-wrap;overflow-wrap:anywhere;background:var(--tint);border-radius:12px;padding:.8rem 1rem;font-size:.9rem;user-select:all}
summary{cursor:pointer;color:var(--accent);font-weight:600;min-height:32px}
.did{margin:0 0 .75rem}.did summary{font-weight:400;color:var(--muted);list-style:none;overflow-wrap:anywhere}.did summary::-webkit-details-marker{display:none}.did b{color:var(--accent);font-weight:600;white-space:nowrap}.did b::after{content:"Show"}.did[open] b::after{content:"Hide"}.did pre{margin:.25rem 0 0;max-height:12rem;overflow:auto}
dialog{border:0;border-radius:20px;padding:1.5rem;width:min(30rem,calc(100vw - 2rem));color:inherit;background:var(--card)}dialog::backdrop{background:#1f1b3a80}
#qr svg{width:220px;height:220px}`;

/** `body` and `script` are written here; anything from outside in them has gone through `esc`. */
function page(title: string, body: string, opts: { wide?: boolean; script?: string } = {}): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(title)}</title>
<style>${STYLE}</style></head>
<body><main${opts.wide ? ' class="wide"' : ''}>${body}</main>${opts.script ? `<script>${opts.script}</script>` : ''}</body></html>`;
}

/** Shared by the pages for whoever runs this. */
const CALL = `
function call(method, path, body) {
  return fetch(path, { method: method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined })
    .then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) {
      if (r.ok) return j;
      if (r.status === 401 && path.indexOf('/admin/') !== 0) location.reload();
      throw new Error(j.error || 'That did not work (' + r.status + ').'); }); });
}
function b64(buf) { return btoa(String.fromCharCode.apply(null, new Uint8Array(buf))).replace(/\\+/g, '-').replace(/\\//g, '_').replace(/=+$/, ''); }
function raw(s) { return Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), function (c) { return c.charCodeAt(0); }); }
function byId(id) { return document.getElementById(id); }
function why(e) { return e && e.name === 'NotAllowedError' ? 'That was cancelled, or took too long.' : (e && e.message) || 'That did not work.'; }
`;

export function renderLogin(landingUrl?: string): string {
  return page('CoActOS hosting', `
<h1>CoActOS hosting</h1>
<p class="muted">For whoever runs this service.</p>
<div class="card">
  <button class="main" id="key" type="button">Sign in with a passkey</button>
  <p class="err" id="err" role="alert"></p>
  <details id="other"><summary>Use the admin token</summary>
    <form id="f"><label>Admin token<input id="t" type="password" autocomplete="current-password" required></label>
    <p class="muted small">Needed the first time, or if you have lost your passkey.</p>
    <button type="submit">Sign in</button></form>
  </details>
</div>
${landingUrl && /^https:\/\//.test(landingUrl) ? `<p class="small"><a href="${esc(landingUrl)}">Looking for CoActOS for your organization?</a></p>` : ''}`, { script: `${CALL}
var err = byId('err');
if (!window.PublicKeyCredential) { byId('key').hidden = true; byId('other').open = true; }
byId('key').addEventListener('click', function () {
  err.textContent = '';
  call('POST', '/admin/passkey/start').then(function (o) {
    return navigator.credentials.get({ publicKey: { challenge: raw(o.challenge), rpId: o.rpId, userVerification: 'required' } });
  }).then(function (c) {
    return call('POST', '/admin/passkey/login', { id: c.id, clientData: b64(c.response.clientDataJSON), authData: b64(c.response.authenticatorData), signature: b64(c.response.signature) });
  }).then(function () { location.href = '/admin'; }, function (e) { err.textContent = why(e); });
});
byId('f').addEventListener('submit', function (e) {
  e.preventDefault();
  err.textContent = '';
  call('POST', '/admin/login', { token: byId('t').value }).then(function () { location.href = '/admin'; }, function (x) { err.textContent = why(x); });
});` });
}

export interface DashboardData {
  tenants: Array<TenantView & { claimUrl: string | null; update: UpdateView }>;
  signups: Array<{ id: string; orgName: string; domain: string; email: string; emailVerified: boolean }>;
  agents: AgentsView;
  passkeys: PasskeyView[];
}

const money = (cents: number) => `$${(cents / 100).toFixed(2)}`;
const badge = (label: string, tone = '') => `<span class="badge ${tone}">${esc(label)}</span>`;
const count = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
const STATUS: Record<string, [string, string]> = {
  active: ['Active', 'ok'], pending_claim: ['Waiting to be claimed', 'warm'], provisioning: ['Being set up', 'warm'], suspended: ['Suspended', 'danger'],
};

/** An identity can be thousands of characters long, so it is shown short, and whole on request. */
function identity(did: string | null): string {
  if (!did) return '<p class="small muted">Identity: none yet</p>';
  if (did.length <= 48) return `<p class="small muted">Identity: ${esc(did)}</p>`;
  return `<details class="did small"><summary>Identity: ${esc(did.slice(0, 24))}…${esc(did.slice(-8))} <b></b></summary><pre>${esc(did)}</pre></details>`;
}

function agentRows(agents: ReportedAgent[]): string {
  if (!agents.length) return '';
  return `<div class="scroll"><table><thead><tr><th>Agent</th><th>This month</th><th>Runs</th><th>Now</th></tr></thead><tbody>${agents.map((a) => `<tr><td>${esc(a.name)}</td><td>${money(a.spentCents)} of ${money(a.monthCents)}</td><td>${a.runs}</td><td>${{ ready: 'Ready', working: 'Working', held: 'Stopped' }[a.state]}${a.note ? `<br><span class="muted small">${esc(a.note)}</span>` : ''}</td></tr>`).join('')}</tbody></table></div>`;
}

/** One organization's agents: what it may have, what it uses, and the button to change that. */
function agentPart(address: string, o: AgentOrg | undefined, view: AgentsView, hosted: boolean): string {
  if (view.server === 'none' && !o) return '';
  const l: AgentLimits = o?.wanted ?? o?.now ?? { slots: 0, mostRunCents: 100, mostMonthCents: 1000 };
  const now = o?.now ?? null;
  const has = now?.agents.length ?? 0;
  const button = `<button class="sm" type="button" data-limits="${esc(JSON.stringify({ address, hosted, isNew: !o?.wanted, ...l, slots: o ? l.slots : 1 }))}">${o ? 'Change' : 'Switch on AI agents'}</button>`;
  if (!o) return `<div class="row"><span class="grow muted">AI agents are off.</span>${button}</div>`;
  const waits = o.wanted && view.server === 'working' && (!now || !now.managed || now.slots !== l.slots || now.mostRunCents !== l.mostRunCents || now.mostMonthCents !== l.mostMonthCents);
  const notes = [
    ...(o.unplaced ? ['Its server does not have its token yet. Press Change and save again.'] : []),
    ...(waits ? ['The agent server takes this over within a minute.'] : []),
    ...(o.wanted ? [] : [now?.managed ? 'It is not on the list here any more.' : 'Set at the agent server. Press Change to manage it here.']),
    ...(now?.note ? [now.note] : []),
  ];
  return `<div class="row"><span class="grow">${l.slots ? `<strong>${has} of ${count(l.slots, 'hosted agent')}</strong>, ${money(now?.spentCents ?? 0)} of ${money(l.slots * l.mostMonthCents)} this month` : `<strong>AI agents are switched off.</strong>${has ? ` The ${count(has, 'agent')} it has ${has === 1 ? 'does' : 'do'} not work.` : ''}`}
<br><span class="muted small">Members may allow one agent at most ${money(l.mostRunCents)} a run and ${money(l.mostMonthCents)} a month. Agents that people run in their own AI tools are not counted.</span></span>${button}</div>
${notes.map((n) => `<p class="small muted">${esc(n)}</p>`).join('')}${agentRows(now?.agents ?? [])}`;
}

const STEPS: Record<UpdateStep, string> = { waiting: 'Waiting for another update', fetch: 'Getting the new version', copy: 'Making a copy', start: 'Starting the new version', back: 'Putting everything back' };

function updatePart(t: TenantView & { update: UpdateView }): string {
  const { newest, security, releases, job } = t.update;
  if (job?.state === 'running') return `<div class="row" data-under-way><span class="grow"><strong>Updating to ${esc(job.to)}.</strong> <span class="muted">${STEPS[job.step]}…</span></span></div>`;
  const failed = job?.state === 'failed' ? `<p class="small err">${esc(job.error ?? 'The last update did not work.')}</p>` : '';
  if (!newest || t.status === 'suspended' || t.status === 'provisioning') return failed;
  const news = releases.map((r) => `<p class="small muted"><strong>${esc(r.version)}</strong>${r.security ? ' (security)' : ''}: ${esc(r.notes.join(' '))}</p>`).join('');
  return `<div class="row"><span class="grow">Version ${esc(newest)} is out. ${security ? badge('Security', 'danger') : ''}</span>
<button class="sm" type="button" data-do="POST" data-path="/api/v1/tenants/${encodeURIComponent(t.domain)}/upgrade" data-ask="Update ${esc(t.org_name)} to ${esc(newest)}? Its server is away for about a minute. A copy is made first, and put back if the new version does not start.">Update</button></div>
${news ? `<details><summary class="small">What is new</summary>${news}</details>` : ''}${failed}`;
}

function nightPart(t: TenantView & { update: UpdateView }): string {
  const n = t.update.nightly;
  if (!n || t.status === 'suspended') return '';
  const at = `/api/v1/tenants/${encodeURIComponent(t.domain)}`;
  const says = t.pinned ? 'Kept on its version, so it does not update itself.' : `${n.on ? 'Updates itself at night' : 'Only security updates at night'}, ${esc(n.timeZone.replaceAll('_', ' '))} time.${t.goes_first ? ' Goes first: it gets a release a day before the others.' : ''}`;
  const button = (label: string, path: string, body: object) => `<button class="sm quiet" type="button" data-do="PUT" data-path="${path}" data-body="${esc(JSON.stringify(body))}">${label}</button>`;
  return `<div class="row"><span class="grow small muted">${says}</span>${button(n.on ? 'Turn off' : 'Turn on', `${at}/update`, { nightly: !n.on })}${button(t.goes_first ? 'Go with the others' : 'Go first', `${at}/goes-first`, { first: !t.goes_first })}</div>`;
}

export function renderDashboard({ tenants, signups, agents, passkeys }: DashboardData): string {
  const agentsAt = (address: string) => agents.orgs.find((o) => o.address === address);
  const elsewhere = agents.orgs.filter((o) => !tenants.some((t) => `https://${t.domain}` === o.address));
  const over = agents.orgs.reduce((sum, o) => sum + (o.wanted ? o.wanted.slots * o.wanted.mostMonthCents : o.now ? o.now.slots * o.now.mostMonthCents : 0), 0);

  const requests = signups.map((s) => `<div class="card"><div class="row"><div class="grow"><h3>${esc(s.orgName)}</h3>
<span class="muted">${esc(s.domain)} · ${esc(s.email)}</span></div>${s.emailVerified ? '' : badge('Address not confirmed', 'warm')}
<button class="sm main" type="button" data-do="POST" data-path="/api/v1/signups/${encodeURIComponent(s.id)}/approve" data-ask="Set up ${esc(s.orgName)} at ${esc(s.domain)}?"${s.emailVerified ? '' : ' disabled'}>Approve</button>
<button class="sm quiet" type="button" data-do="POST" data-path="/api/v1/signups/${encodeURIComponent(s.id)}/reject" data-ask="Turn down this request?">Turn down</button></div></div>`).join('');

  const cards = tenants.map((t) => {
    const [label, tone] = STATUS[t.status] ?? [t.status, ''];
    const members = typeof t.usage?.memberCount === 'number' ? ` · ${count(t.usage.memberCount, 'member')}` : '';
    return `<div class="card"><div class="top"><h3>${esc(t.org_name)}</h3>${badge(label, tone)}</div>
<p class="muted small"><a href="https://${esc(t.domain)}">${esc(t.domain)}</a> · version ${esc(t.version)}${members} · ${esc(t.owner_email)}</p>
${t.claimUrl ? `<p class="small">Only the person who should claim it may have this link: <a href="${esc(t.claimUrl)}">claim link</a></p>` : ''}
${updatePart(t)}
${nightPart(t)}
${t.status === 'suspended' ? '' : agentPart(`https://${t.domain}`, agentsAt(`https://${t.domain}`), agents, true)}
<details><summary class="small">More</summary><p class="small muted">Port ${t.port}</p>
${identity(t.vtn_did)}
${t.usage ? `<p class="small muted">${Object.entries(t.usage).map(([k, v]) => `${esc(k)}: ${esc(String(v))}`).join(', ')}</p>` : ''}
<button class="sm danger" type="button" data-do="DELETE" data-path="/api/v1/tenants/${encodeURIComponent(t.domain)}" data-type="${esc(t.domain)}">Delete this organization</button></details></div>`;
  }).join('');

  const ago = agents.heardAt ? Math.max(0, Math.round(Date.now() / 1000 - agents.heardAt)) : null;
  const heard = ago === null ? 'not yet' : ago < 90 ? `${ago} seconds ago` : ago < 5400 ? `${Math.round(ago / 60)} minutes ago` : `${Math.round(ago / 3600)} hours ago`;
  const server = agents.server === 'none'
    ? `<div class="card"><p>Your agent server is not connected here yet. Once it is, you can switch AI agents on for an organization and see what they cost.</p><button class="main" type="button" id="connect">Connect the agent server</button></div>`
    : `<div class="card"><div class="top"><h3>Agent server</h3>${agents.server === 'working' ? badge('Working', 'ok') : badge('Not answering', 'danger')}</div>
<p><strong>${money(agents.spentCents)}</strong>${agents.ceilingCents === null ? '' : ` of ${money(agents.ceilingCents)}`} spent on AI this month. <span class="muted">Last heard from: ${heard}.</span></p>
${agents.ceilingCents === null ? '<p class="small muted">It has no ceiling of its own. Set one there with the “ceiling” command, so that nothing done here can cost more.</p>' : over > agents.ceilingCents ? `<p class="small muted">What you allow adds up to ${money(over)} a month. The agent server stops all work at its own ceiling of ${money(agents.ceilingCents)}.</p>` : ''}
<details><summary class="small">More</summary><p class="small muted">Connecting again replaces the connection there is now.</p><div class="row"><button class="sm" type="button" id="connect">Connect again</button>
<button class="sm danger" type="button" data-do="DELETE" data-path="/api/v1/agent-host" data-ask="Disconnect the agent server? It goes on with the limits it has now.">Disconnect</button></div></details></div>`;

  const keys = passkeys.map((p) => `<div class="row"><span class="grow">${esc(p.name)} <span class="muted small">added ${new Date(p.createdAt * 1000).toISOString().slice(0, 10)}</span></span>
<button class="sm quiet" type="button" data-do="DELETE" data-path="/admin/passkeys/${encodeURIComponent(p.id)}" data-ask="Remove this passkey?">Remove</button></div>`).join('');

  return page('CoActOS hosting', `
<div class="top"><h1>CoActOS hosting</h1><button class="sm quiet" type="button" data-do="POST" data-path="/admin/logout">Sign out</button></div>
${passkeys.length ? '' : `<div class="card"><h3>Sign in without the token next time</h3><p class="muted">Add a passkey, and you sign in here with Touch ID, your phone or your computer’s password.</p><button class="main" type="button" data-passkey>Add a passkey</button></div>`}
${signups.length ? `<h2>Requests</h2>${requests}` : ''}
<div class="top"><h2>Organizations</h2>${tenants.filter((t) => t.update.newest && !t.pinned && t.update.job?.state !== 'running').length > 1 ? '<button class="sm" type="button" data-do="POST" data-path="/api/v1/upgrades" data-ask="Update every organization to the newest version? They are done one after another.">Update all</button>' : ''}</div>${cards || '<p class="muted">There are none yet.</p>'}
<h2>AI agents</h2>${server}
${elsewhere.map((o) => `<div class="card"><h3>${esc(o.address.replace(/^https:\/\//, ''))}</h3><p class="muted small">Not one of the organizations above</p>${agentPart(o.address, o, agents, false)}</div>`).join('')}
${agents.others.length ? `<div class="card"><h3>Other agents at the agent server</h3>${agentRows(agents.others)}</div>` : ''}
${agents.server === 'none' ? '' : '<button class="sm" type="button" id="elsewhere">Add an organization that is not listed above</button>'}
${passkeys.length ? `<h2>Signing in</h2><div class="card">${keys}<p></p><button class="sm" type="button" data-passkey>Add another passkey</button></div>` : ''}
<p class="err" id="err" role="alert"></p>

<dialog id="limits" aria-labelledby="lt"><form><h3 id="lt">AI agents</h3><p class="muted small" id="lw"></p>
<label id="la">Address<input name="address" placeholder="org.example.com" autocapitalize="none" spellcheck="false"></label>
<label>How many agents it may have<input name="slots" inputmode="numeric" pattern="\\d{1,3}" required></label><span class="muted small">0 switches them off, and stops the ones it has.</span>
<label>Most a member may allow for one run, in US dollars<input name="run" inputmode="decimal" pattern="\\d{1,5}([.,]\\d{1,2})?" required></label>
<label>Most a member may allow for one agent in a month, in US dollars<input name="month" inputmode="decimal" pattern="\\d{1,5}([.,]\\d{1,2})?" required></label>
<p><strong id="sum"></strong></p><p class="err" role="alert"></p>
<div class="row"><button class="main" type="submit">Save</button><button class="quiet" type="button" data-close>Cancel</button></div></form></dialog>
<dialog id="show" aria-labelledby="st"><h3 id="st"></h3><p id="sw"></p><pre id="sc"></pre><div class="row"><button class="main" type="button" id="copy">Copy</button><button class="quiet" type="button" id="done">Done</button></div></dialog>`, { wide: true, script: `${CALL}
var err = byId('err'), dlg = byId('limits'), form = dlg.querySelector('form'), hosted = false;
function fail(e) { err.textContent = why(e); err.scrollIntoView({ block: 'center' }); }
function busy(b, p) { b.disabled = true; return p.then(function (v) { b.disabled = false; return v; }, function (e) { b.disabled = false; throw e; }); }
function reload() { location.reload(); }
function show(title, words, code) { byId('st').textContent = title; byId('sw').textContent = words; byId('sc').textContent = code; byId('copy').textContent = 'Copy'; byId('show').showModal(); }
byId('copy').addEventListener('click', function () { navigator.clipboard.writeText(byId('sc').textContent).then(function () { byId('copy').textContent = 'Copied'; }); });
byId('done').addEventListener('click', reload);
document.querySelectorAll('[data-do]').forEach(function (b) { b.addEventListener('click', function () {
  err.textContent = '';
  if (b.dataset.type && prompt('This wipes everything the organization has, for good. Type ' + b.dataset.type + ' to go on.') !== b.dataset.type) return;
  if (b.dataset.ask && !confirm(b.dataset.ask)) return;
  busy(b, call(b.dataset.do, b.dataset.path, b.dataset.body ? JSON.parse(b.dataset.body) : undefined)).then(reload, fail);
}); });
document.querySelectorAll('[data-passkey]').forEach(function (b) { b.addEventListener('click', function () {
  err.textContent = '';
  if (!window.PublicKeyCredential) return fail(new Error('This browser has no passkeys.'));
  busy(b, call('POST', '/admin/passkeys/start').then(function (o) {
    return navigator.credentials.create({ publicKey: { challenge: raw(o.challenge), rp: { id: o.rpId, name: 'CoActOS hosting' },
      user: { id: crypto.getRandomValues(new Uint8Array(16)), name: 'CoActOS hosting', displayName: 'CoActOS hosting' },
      pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
      excludeCredentials: o.known.map(function (id) { return { type: 'public-key', id: raw(id) }; }),
      authenticatorSelection: { residentKey: 'required', userVerification: 'required' } } });
  }).then(function (c) {
    var ua = navigator.userAgent, name = /iPhone/.test(ua) ? 'iPhone' : /Mac/.test(ua) ? 'Mac' : /Android/.test(ua) ? 'Android phone' : /Windows/.test(ua) ? 'Windows computer' : 'Passkey';
    return call('POST', '/admin/passkeys', { id: c.id, name: name, publicKey: b64(c.response.getPublicKey()), clientData: b64(c.response.clientDataJSON) });
  })).then(reload, function (e) { fail(e && e.name === 'InvalidStateError' ? new Error('This device has a passkey for here already.') : e); });
}); });
function cents(v) { return Math.round(Number(v.replace(',', '.')) * 100); }
function sum() { var n = Number(form.slots.value), m = cents(form.month.value); byId('sum').textContent = n > 0 && m > 0 ? 'Up to $' + (n * m / 100).toFixed(2) + ' a month for this organization.' : ''; }
form.addEventListener('input', sum);
function limits(o) {
  hosted = o.hosted;
  form.address.value = o.address.replace('https://', ''); byId('la').hidden = !!o.address; form.address.required = !o.address;
  byId('lt').textContent = o.address ? 'AI agents for ' + form.address.value : 'An organization that is not listed';
  byId('lw').textContent = o.hosted ? (o.isNew ? 'Saving restarts the organization’s server, which takes a few seconds.' : '') : (o.isNew ? 'After saving you get a line to put in the .env file of that organization’s server.' : '');
  form.slots.value = o.slots; form.run.value = (o.mostRunCents / 100).toFixed(2); form.month.value = (o.mostMonthCents / 100).toFixed(2);
  form.querySelector('.err').textContent = ''; sum(); dlg.showModal();
}
document.querySelectorAll('[data-limits]').forEach(function (b) { b.addEventListener('click', function () { limits(JSON.parse(b.dataset.limits)); }); });
if (byId('elsewhere')) byId('elsewhere').addEventListener('click', function () { limits({ address: '', hosted: false, isNew: true, slots: 1, mostRunCents: 100, mostMonthCents: 1000 }); });
form.querySelector('[data-close]').addEventListener('click', function () { dlg.close(); });
form.addEventListener('submit', function (e) {
  e.preventDefault();
  busy(form.querySelector('[type=submit]'), call('PUT', '/api/v1/agent-orgs', { address: form.address.value, slots: Number(form.slots.value), mostRunCents: cents(form.run.value), mostMonthCents: cents(form.month.value) }))
    .then(function (r) {
      if (!r.line) return reload();
      dlg.close();
      show('One more step', 'Put this line in the .env file of that organization’s server, in place of any line there that begins the same way, and restart it. It is secret, and is not shown again.', r.line);
    }, function (x) { form.querySelector('.err').textContent = why(x); });
});
if (document.querySelector('[data-under-way]')) setTimeout(function again() { if (document.querySelector('dialog[open]')) setTimeout(again, 4000); else reload(); }, 4000);
byId('connect').addEventListener('click', function () {
  busy(byId('connect'), call('POST', '/api/v1/agent-host/code')).then(function (r) {
    show('Connect the agent server', 'On the agent server, go to /opt/coactos/agent-service and run this within 15 minutes. It works once. Then press Done.', r.command);
  }, fail);
});` });
}

export function renderWizard(): string {
  return page('Start your organization', `<h1>Start your organization</h1>
<p class="muted">Choose a name and a <strong>.coactos.com</strong> address. You confirm your email address, we look at your request, and then you claim your organization with the CoActOS app.</p>
<form id="f" class="card">
<label>Organization name<input name="orgName" maxlength="120" required></label>
<label>Your email<input name="email" type="email" required></label>
<label>Address <span class="muted">(optional)</span><input name="subdomain" placeholder="acme" autocapitalize="none" spellcheck="false"></label>
<p></p><button class="main" type="submit">Send the request</button>
<p id="result" role="status"></p></form>`, { script: `document.getElementById('f').addEventListener('submit', async (e) => {
  e.preventDefault();
  const r = document.getElementById('result');
  const fd = new FormData(e.target);
  const body = { orgName: fd.get('orgName'), email: fd.get('email'), subdomain: fd.get('subdomain') };
  const res = await fetch('/api/v1/signups', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const j = await res.json().catch(() => ({}));
  r.textContent = '';
  if (!res.ok) { r.textContent = j.error || ('Error ' + res.status); return; }
  r.textContent = 'Check your email and open the link we sent you. Once your address is confirmed, we will review your request.';
});` });
}

export function renderVerified(): string {
  return page('Email confirmed', '<h1>Email confirmed</h1><p>Thank you. We will look at your request and email you a link when your organization is ready to claim.</p>');
}

export function renderClaim(): string {
  return page('Claim your organization', `<div style="text-align:center"><h1>Claim your organization</h1>
<p id="domain"></p><div id="qr"></div><p id="status"></p>
<p><a class="btn main" id="open" href="#">Open in CoActOS</a></p>
<p class="err" id="err" role="alert"></p></div>`, { script: `var query = new URLSearchParams(location.search);
var domain = query.get('domain') || '';
if (!domain) { document.getElementById('domain').textContent = 'Missing domain.'; }
else {
  document.getElementById('domain').textContent = domain;
  fetch('/api/v1/claim', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ domain: domain, key: query.get('key') || '' }) })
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
}` });
}
