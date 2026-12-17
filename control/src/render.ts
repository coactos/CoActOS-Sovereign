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

export function renderDashboard(tenants: DashboardRow[]): string {
  const rows = tenants.length
    ? tenants.map((t) => {
      const usage = t.usage
        ? Object.entries(t.usage).map(([k, v]) => `${esc(k)}=${esc(String(v))}`).join(' ')
        : '—';
      return `<tr><td>${esc(t.domain)}</td><td>${esc(t.status)}</td><td>${t.port}</td><td>${esc(t.version)}</td><td>${esc(t.org_name)}</td><td>${esc(t.owner_email)}</td><td>${t.vtn_did ? 'claimed' : '—'}</td><td>${usage}</td></tr>`;
    }).join('\n')
    : '<tr><td colspan="8">No tenants yet.</td></tr>';

  return `<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>CoActOS hosting</title>
<style>body{font-family:system-ui,sans-serif;max-width:64rem;margin:2rem auto;padding:0 1rem;line-height:1.5}table{border-collapse:collapse;width:100%;font-size:.9rem}td,th{border-bottom:1px solid #e3e3e3;padding:.4rem .5rem;text-align:left;vertical-align:top}</style></head>
<body><h1>CoActOS hosting</h1><table><thead><tr><th>Domain</th><th>Status</th><th>Port</th><th>Version</th><th>Org</th><th>Owner</th><th>Identity</th><th>Usage</th></tr></thead><tbody>${rows}</tbody></table></body></html>`;
}