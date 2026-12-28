/**
 * Which release of the organization server is the newest, and what is new in each.
 *
 * GitHub gets a release only once its server package is there (see .github/workflows/ci.yml),
 * so what is found here can be installed. `releases.json` is read as it was at that release.
 */
const API = 'https://api.github.com/repos/coactos/CoActOS-Sovereign/releases/latest';
const RAW = 'https://raw.githubusercontent.com/coactos/CoActOS-Sovereign';

export interface Release { version: string; date: string; /** Fixes something that puts organizations at risk. */ security: boolean; notes: string[] }
export interface Releases { newest: string; list: Release[] }

export const isVersion = (v: unknown): v is string => typeof v === 'string' && /^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(v);
/** Below 0 when `a` is older than `b`. */
export function compare(a: string, b: string): number {
  const [x, y] = [a, b].map((v) => (isVersion(v) ? v : '0.0.0').split('.').map(Number));
  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
}

export function readReleases(raw: unknown): Release[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((r) => isVersion(r?.version)).slice(0, 200).map((r) => ({
    version: r.version, date: typeof r.date === 'string' ? r.date.slice(0, 10) : '', security: r.security === true,
    notes: (Array.isArray(r.notes) ? r.notes : []).filter((n: unknown) => typeof n === 'string').slice(0, 30).map((n: string) => n.slice(0, 400)),
  }));
}

export async function fetchReleases(fetchFn: typeof fetch = fetch): Promise<Releases> {
  const get = async (url: string) => {
    const res = await fetchFn(url, { headers: { accept: 'application/json', 'user-agent': 'coactos-control' }, signal: AbortSignal.timeout(15_000) });
    if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
    return res.json() as Promise<any>;
  };
  const newest = String((await get(API)).tag_name ?? '').replace(/^v/, '');
  if (!isVersion(newest)) throw new Error('GitHub names no release');
  return { newest, list: readReleases(await get(`${RAW}/v${newest}/releases.json`)) };
}
