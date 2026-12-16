/** Pure tenant-allocation helpers — no I/O, so they're trivial to test. */

export const BASE_DOMAIN = 'coactos.com';
/** Per-tenant loopback ports start here (3000 is the dev loopback). */
export const PORT_BASE = 3001;

export const RESERVED_SLUGS = new Set(['www', 'sovereign', 'directory', 'admin', 'mail', 'api', 'app', 'control']);

/** Turn an org name into a subdomain slug (lowercase alnum + single hyphens). */
export function slugify(name: string): string {
  return name.toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 63);
}

export function projectFor(slug: string): string {
  return `coactos-${slug}`;
}

export function domainFor(slug: string, base = BASE_DOMAIN): string {
  return `${slug}.${base}`;
}

/** First free loopback port at or above PORT_BASE. */
export function nextPort(taken: ReadonlySet<number>): number {
  let p = PORT_BASE;
  while (taken.has(p)) p++;
  return p;
}

/** Return an error string for an invalid slug, or null when acceptable. */
export function validateSlug(slug: string): string | null {
  if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/.test(slug)) return 'Use lowercase letters, numbers and hyphens only.';
  if (slug.length < 2) return 'That name is too short.';
  if (RESERVED_SLUGS.has(slug)) return 'That name is reserved.';
  return null;
}