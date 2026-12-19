/** Cloudflare DNS automation: create/remove a proxied A record per tenant. */
import type { DnsProvider } from './types.js';

export interface CloudflareDnsOpts {
  token: string;
  zoneId: string;
  /** The origin IP all tenant A records point at. */
  ip: string;
}

export function makeCloudflareDns(opts: CloudflareDnsOpts): DnsProvider {
  const base = `https://api.cloudflare.com/client/v4/zones/${opts.zoneId}/dns_records`;
  const headers = { authorization: `Bearer ${opts.token}`, 'content-type': 'application/json' };
  return {
    async create(domain) {
      const res = await fetch(base, {
        method: 'POST',
        headers,
        body: JSON.stringify({ type: 'A', name: domain, content: opts.ip, proxied: true, ttl: 1 }),
      });
      if (!res.ok) throw new Error(`cloudflare create ${domain}: ${res.status} ${await res.text()}`);
    },
    async remove(domain) {
      const list = await fetch(`${base}?name=${encodeURIComponent(domain)}`, { headers });
      if (!list.ok) throw new Error(`cloudflare list ${domain}: ${list.status}`);
      const j = (await list.json()) as { result?: Array<{ id: string }> };
      const id = j.result?.[0]?.id;
      if (!id) return;
      const del = await fetch(`${base}/${id}`, { method: 'DELETE', headers });
      if (!del.ok) throw new Error(`cloudflare delete ${domain}: ${del.status}`);
    },
  };
}