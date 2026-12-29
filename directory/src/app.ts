/**
 * The public CoActOS instance directory — a standalone registry.
 *
 * Instances push a **signed** listing here when an org admin toggles "list this
 * org publicly" (and push `listed: false` to de-publish). The registry verifies
 * each listing against the signer's `did:peer:4` DID, so it is an **index, never
 * an authority**: it cannot invent or alter a listing, only hold the signed text.
 */
import Fastify, { type FastifyInstance } from 'fastify';
import { VERSION } from '@coactos/client-core/version';
import {
  INSTANCE_LISTING_DESCRIPTOR,
  instanceIssuerPublicKey,
  verifyInstanceListing,
  type InstanceListingDescriptor,
} from '@coactos/client-core/instance-listing';
import { readFileSync } from 'node:fs';
import type { DirectoryDb } from './db.js';
import { askInstance, isInstanceUrl, type AskInstance, type InstanceIdentity } from './instance.js';
import { renderIndex } from './render.js';
import { LANDSCAPE } from '../../server/src/directory/landscape.js';

const MAX_ORGS = 500;
/** How far a server's clock may be off. A listing dated further away is an old one, or a mistake. */
const MAX_CLOCK_DIFFERENCE_MS = 3_600_000;

/** The logo and icons are the landing page's own files, so there is one copy of each. */
const ASSETS = ['logo.png', 'favicon.png', 'icon.png'] as const;
const byName = new Intl.Collator('en', { sensitivity: 'base', numeric: true });

interface DirectoryRow {
  org_did: string;
  issuer_did: string;
  org_name: string;
  domain: string;
  public_url: string;
  listed_at: string;
  descriptor: string;
  signature: string;
  signer_key: string;
}

export interface DirectoryListingView {
  orgDid: string;
  issuerDid: string;
  orgName: string;
  domain: string;
  publicUrl: string;
  listedAt: string;
  descriptor: InstanceListingDescriptor;
  signature: string;
  signerKey: string;
}

function makeRateLimiter() {
  const hits = new Map<string, number[]>();
  return (ip: string, max = 60): boolean => {
    const now = Date.now();
    const window = (hits.get(ip) ?? []).filter((t) => now - t < 60_000);
    if (window.length >= max) return false;
    window.push(now);
    hits.set(ip, window);
    return true;
  };
}

export function buildApp(db: DirectoryDb, opts: { buildSha?: string | null; ask?: AskInstance } = {}): FastifyInstance {
  const ask = opts.ask ?? askInstance;
  const app = Fastify({ logger: false, trustProxy: 'loopback, linklocal, uniquelocal', bodyLimit: 256 * 1024 });
  const limit = makeRateLimiter();
  const sha = opts.buildSha ?? process.env.COACTOS_GIT_SHA ?? null;

  const rows = () => (db.raw.prepare(
    `SELECT org_did, issuer_did, org_name, domain, public_url, listed_at, descriptor, signature, signer_key
       FROM listings ORDER BY listed_at DESC LIMIT ?`).all(MAX_ORGS) as unknown as DirectoryRow[])
    .sort((a, b) => byName.compare(a.org_name.trim(), b.org_name.trim()) || byName.compare(a.domain, b.domain));
  const toView = (r: DirectoryRow): DirectoryListingView => ({
    orgDid: r.org_did,
    issuerDid: r.issuer_did,
    orgName: r.org_name,
    domain: r.domain,
    publicUrl: r.public_url,
    listedAt: r.listed_at,
    descriptor: JSON.parse(r.descriptor) as InstanceListingDescriptor,
    signature: r.signature,
    signerKey: r.signer_key,
  });

  app.get('/healthz', { logLevel: 'warn' }, async () => {
    db.raw.prepare('SELECT 1').get();
    return { ok: true, version: VERSION, gitSha: sha };
  });

  app.get('/api/v1/directory', async () => ({ orgs: rows().map(toView) }));

  // The push endpoint: populate (listed: true) or de-populate (listed: false).
  app.post<{ Body: Record<string, unknown> }>('/api/v1/listings', async (req, reply) => {
    if (!limit(req.ip)) return reply.status(429).send({ error: 'Too many requests. Wait a minute and try again.' });
    const descriptor = req.body?.descriptor as InstanceListingDescriptor | undefined;
    const signature = typeof req.body?.signature === 'string' ? req.body.signature : '';
    if (!descriptor || typeof descriptor !== 'object' || descriptor.v !== INSTANCE_LISTING_DESCRIPTOR) {
      return reply.status(400).send({ error: 'A valid listing descriptor is required.' });
    }
    if (!verifyInstanceListing(descriptor, signature)) {
      return reply.status(401).send({ error: 'The listing signature does not verify against its signer DID.' });
    }
    const expectedKey = instanceIssuerPublicKey(descriptor);
    if (typeof req.body?.signerKey === 'string' && req.body.signerKey && req.body.signerKey !== expectedKey) {
      return reply.status(401).send({ error: 'The signer key does not match the signer DID.' });
    }

    const at = Date.parse(descriptor.listedAt);
    if (!(Math.abs(Date.now() - at) <= MAX_CLOCK_DIFFERENCE_MS)) {
      return reply.status(409).send({ error: 'The listing has the wrong date. Check the clock of the server.' });
    }
    const entry = () => db.raw.prepare('SELECT issuer_did, domain, public_url, listed_at FROM listings WHERE org_did = ?')
      .get(descriptor.orgDid) as Pick<DirectoryRow, 'issuer_did' | 'domain' | 'public_url' | 'listed_at'> | undefined;
    const isOlder = () => at < Date.parse(entry()?.listed_at ?? '');
    const older = { error: 'The directory already has a newer listing.' };
    const stored = entry();
    const sameSigner = stored?.issuer_did === descriptor.issuerDid;
    if (isOlder()) return reply.status(409).send(older);

    if (descriptor.listed) {
      if (![descriptor.orgDid, descriptor.orgName, descriptor.domain].every((s) => typeof s === 'string' && s)) {
        return reply.status(400).send({ error: 'A valid listing descriptor is required.' });
      }
      // A new entry, or one that moves: the server at that address has to say it is this organization.
      if (!sameSigner || stored?.public_url !== descriptor.publicUrl || stored.domain !== descriptor.domain) {
        if (!isInstanceUrl(descriptor.publicUrl)) {
          return reply.status(400).send({ error: 'Only organizations with an https address can be listed.' });
        }
        let found: InstanceIdentity;
        try {
          found = await ask(descriptor.publicUrl);
        } catch {
          return reply.status(422).send({ error: `The directory could not reach the organization at ${descriptor.publicUrl}. It has to be reachable from the internet.` });
        }
        const signerOk = found.issuerDid ? found.issuerDid === descriptor.issuerDid : !stored || sameSigner;
        if (found.vtnDid !== descriptor.orgDid || found.domain !== descriptor.domain || !signerOk) {
          return reply.status(403).send({ error: `The server at ${descriptor.publicUrl} is not the organization in this listing.` });
        }
        if (isOlder()) return reply.status(409).send(older);
        // An organization set up anew at the same address takes the place of the one before.
        db.raw.prepare('DELETE FROM listings WHERE public_url = ? AND org_did <> ?').run(descriptor.publicUrl, descriptor.orgDid);
      }
      db.raw.prepare(
        `INSERT INTO listings (org_did, issuer_did, org_name, domain, public_url, listed_at, descriptor, signature, signer_key, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, unixepoch())
         ON CONFLICT (org_did) DO UPDATE SET
           issuer_did = excluded.issuer_did, org_name = excluded.org_name, domain = excluded.domain,
           public_url = excluded.public_url, listed_at = excluded.listed_at, descriptor = excluded.descriptor,
           signature = excluded.signature, signer_key = excluded.signer_key, updated_at = unixepoch()`,
      ).run(
        descriptor.orgDid, descriptor.issuerDid, descriptor.orgName, descriptor.domain,
        descriptor.publicUrl, descriptor.listedAt, JSON.stringify(descriptor), signature,
        typeof req.body?.signerKey === 'string' ? req.body.signerKey : (expectedKey ?? ''),
      );
    } else {
      if (stored && !sameSigner) return reply.status(403).send({ error: 'Only the organization itself can withdraw its listing.' });
      db.raw.prepare('DELETE FROM listings WHERE org_did = ?').run(descriptor.orgDid);
    }
    return { listed: descriptor.listed, orgDid: descriptor.orgDid };
  });

  for (const name of ASSETS) {
    const data = readFileSync(new URL(`../../landing/${name}`, import.meta.url));
    app.get(`/${name}`, async (_req, reply) =>
      reply.type('image/png').header('cache-control', 'public, max-age=86400').send(data));
  }

  // The picture organizations have on their own page until they add one.
  const placeholder = LANDSCAPE.replace('<svg ', '<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600" ');
  app.get('/placeholder.svg', async (_req, reply) =>
    reply.type('image/svg+xml').header('cache-control', 'public, max-age=86400').send(placeholder));

  app.get('/', async (_req, reply) => {
    reply.type('text/html').header('cache-control', 'public, max-age=60');
    const panels = rows().map(toView).map((v) => ({
      orgName: v.orgName,
      domain: v.domain,
      publicUrl: v.publicUrl,
      description: v.descriptor.description,
      joinButton: v.descriptor.joinButton,
      logoUrl: v.descriptor.logoUrl,
      // Sent by organizations whose server knows how to; older ones leave it out.
      memberCount: (v.descriptor as { memberCount?: number }).memberCount,
    }));
    return renderIndex(panels);
  });

  return app;
}