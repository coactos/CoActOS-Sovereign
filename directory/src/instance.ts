/** Asks the server at an organization's address who it is, before the directory lists that address. */
import { lookup } from 'node:dns';
import { request } from 'node:https';
import { BlockList, isIP, type LookupFunction } from 'node:net';

export interface InstanceIdentity {
  domain: string;
  vtnDid: string;
  /** The DID its listings are signed with. Absent on servers from before 1.0.19. */
  issuerDid?: string;
}

export type AskInstance = (publicUrl: string) => Promise<InstanceIdentity>;

const TIMEOUT_MS = 8_000;
const MAX_BYTES = 256 * 1024;

/** Addresses that are not on the public internet: the directory never connects to those. */
const inside = new BlockList();
for (const [net, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 3],
] as const) inside.addSubnet(net, bits, 'ipv4');
const outside6 = new BlockList();
outside6.addSubnet('2000::', 3, 'ipv6');
for (const [net, bits] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16]] as const) inside.addSubnet(net, bits, 'ipv6');

export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return !inside.check(address, 'ipv4');
  return family === 6 && outside6.check(address, 'ipv6') && !inside.check(address, 'ipv6');
}

/** The check sits in the connection's own lookup, so the address checked is the address used. */
const publicOnly: LookupFunction = (hostname, options, callback) => {
  lookup(hostname, { ...options, all: true }, (err, found) => {
    if (err) return callback(err, '', 0);
    const ok = found.filter((a) => isPublicAddress(a.address));
    if (!ok.length) return callback(new Error('not a public address'), '', 0);
    if (options.all) return (callback as unknown as (e: null, a: typeof ok) => void)(null, ok);
    callback(null, ok[0].address, ok[0].family);
  });
};

/** A plain https address with a name, and nothing after it. */
export function isInstanceUrl(publicUrl: unknown): publicUrl is string {
  if (typeof publicUrl !== 'string') return false;
  try {
    const u = new URL(publicUrl);
    return u.protocol === 'https:' && u.port === '' && u.origin === publicUrl
      && isIP(u.hostname.replace(/^\[|\]$/g, '')) === 0;
  } catch {
    return false;
  }
}

/** Redirects are not followed: the address itself has to answer. */
export const askInstance: AskInstance = (publicUrl) => new Promise((resolve, reject) => {
  if (!isInstanceUrl(publicUrl)) return reject(new Error('not an https address'));
  const req = request(`${publicUrl}/.well-known/coactos`, {
    lookup: publicOnly, agent: false, signal: AbortSignal.timeout(TIMEOUT_MS), headers: { accept: 'application/json', 'user-agent': 'coactos-directory' },
  }, (res) => {
    if (res.statusCode !== 200) { res.resume(); req.destroy(); return reject(new Error(`status ${res.statusCode}`)); }
    const parts: Buffer[] = [];
    let size = 0;
    res.on('data', (c: Buffer) => {
      size += c.length;
      if (size > MAX_BYTES) req.destroy(new Error('answer too long')); else parts.push(c);
    });
    res.on('error', reject);
    res.on('end', () => {
      try {
        const j = JSON.parse(Buffer.concat(parts).toString('utf8')) as Record<string, unknown>;
        if (j.service !== 'coactos-instance' || typeof j.domain !== 'string' || typeof j.vtnDid !== 'string') throw new Error('not a CoActOS server');
        resolve({ domain: j.domain, vtnDid: j.vtnDid, issuerDid: typeof j.issuerDid === 'string' ? j.issuerDid : undefined });
      } catch (err) {
        reject(err as Error);
      }
    });
  });
  req.on('error', reject);
  req.end();
});
