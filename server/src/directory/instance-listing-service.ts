/**
 * An org can opt in to the public instance directory. The listing is signed by
 * the org's credential-issuer (C-DID) key — the same approach as a Space listing
 * (`space-directory-service.ts`) — and pushed to the standalone directory
 * registry pointed at by `COACTOS_DIRECTORY_URL`. While the org is listed, the
 * listing is pushed again whenever what it says changes (name, picture, member
 * count, how to join), so the directory shows the org as it is now.
 */
import { createHash } from 'node:crypto';
import {
  INSTANCE_LISTING_DESCRIPTOR,
  signInstanceListing,
  type InstanceListingDescriptor,
} from '@coactos/client-core/instance-listing';
import type { Db } from '../db/sqlite.js';
import type { TrustDb } from '../trust/trust-db.js';
import { communitySigner } from '../trust/membership-credentials.js';
import { IdentityError } from '../identity/member-identity.js';
import type { AuthedMember } from '../identity/member-service.js';

export interface InstanceListingView {
  listed: boolean;
  listedAt: string | null;
  directoryUrl: string | null;
}

const REFRESH_MS = 60_000;

const toIso = (d: Date | string): string => (d instanceof Date ? d.toISOString() : String(d));

export class InstanceListingService {
  readonly #db: Db;
  readonly #trust: TrustDb;
  readonly #publicUrl: string;
  readonly #keySecret: string;
  readonly #directoryUrl: string | null;
  /** What the directory was last told, without the date. Empty after a restart, so it is told once more. */
  #sent: string | null = null;
  /** Pushes go one at a time: a refresh must never land after an admin's "unlist". */
  #queue: Promise<unknown> = Promise.resolve();

  constructor(deps: { db: Db; trust: TrustDb; publicUrl: string; keySecret: string; directoryUrl?: string }) {
    this.#db = deps.db;
    this.#trust = deps.trust;
    this.#publicUrl = deps.publicUrl.replace(/\/+$/, '');
    this.#keySecret = deps.keySecret;
    this.#directoryUrl = deps.directoryUrl?.replace(/\/+$/, '') || null;
    if (this.#directoryUrl) {
      // The directory being away for a while is no trouble: the next round tries again.
      setInterval(() => void this.refresh().catch(() => {}), REFRESH_MS).unref();
    }
  }

  #inTurn<T>(work: () => Promise<T>): Promise<T> {
    const run = this.#queue.then(work);
    this.#queue = run.catch(() => {});
    return run;
  }

  /** Tell the directory what changed since it was last told. True when something was sent. */
  refresh(): Promise<boolean> {
    return this.#inTurn(async () => {
      if (!this.#directoryUrl || !(await this.view()).listed) return false;
      const content = await this.#content(true);
      if (JSON.stringify(content) === this.#sent) return false;
      await this.#send(content);
      return true;
    });
  }

  /** The DID that signs this org's listings, so the directory can check a listing against the org's own address. */
  async issuerDid(): Promise<string | null> {
    const r = (await this.#db.query('SELECT vtn_identity_uuid FROM app.instance WHERE id = 1')).rows[0] as { vtn_identity_uuid: string | null } | undefined;
    if (!r?.vtn_identity_uuid) return null;
    return (await communitySigner(this.#trust.ds, r.vtn_identity_uuid, this.#keySecret)).issuerDid;
  }

  async view(): Promise<InstanceListingView> {
    const r = (await this.#db.query('SELECT directory_listed, directory_listed_at FROM app.instance WHERE id = 1')).rows[0] as
      | { directory_listed: number | boolean; directory_listed_at: Date | string | null } | undefined;
    return {
      listed: Boolean(r?.directory_listed),
      listedAt: r?.directory_listed_at ? toIso(r.directory_listed_at) : null,
      directoryUrl: this.#directoryUrl,
    };
  }

  async publish(m: AuthedMember): Promise<InstanceListingView> {
    if (!m.isOrgAdmin) throw new IdentityError('Only organization admins can list the organization.', 403);
    this.#requireDirectory();
    return this.#inTurn(async () => {
      await this.#send(await this.#content(true));
      await this.#db.query('UPDATE app.instance SET directory_listed = true, directory_listed_at = now() WHERE id = 1');
      return this.view();
    });
  }

  async unlist(m: AuthedMember): Promise<InstanceListingView> {
    if (!m.isOrgAdmin) throw new IdentityError('Only organization admins can unlist the organization.', 403);
    this.#requireDirectory();
    return this.#inTurn(async () => {
      if (!(await this.view()).listed) throw new IdentityError('This organization is not listed.', 404);
      await this.#send(await this.#content(false));
      await this.#db.query('UPDATE app.instance SET directory_listed = false, directory_listed_at = NULL WHERE id = 1');
      return this.view();
    });
  }

  #requireDirectory(): void {
    if (!this.#directoryUrl) throw new IdentityError('No public directory is configured for this instance.', 409);
  }

  /** What the listing says, all but its signer and date. */
  async #content(listed: boolean): Promise<Omit<InstanceListingDescriptor, 'issuerDid' | 'listedAt'>> {
    const inst = (await this.#db.query(
      `SELECT org_name, domain, vtn_did, org_description, landing_hide_description, landing_join_button,
              landing_show_members, landing_logo_url, landing_logo_data FROM app.instance WHERE id = 1`,
    )).rows[0] as {
      org_name: string; domain: string; vtn_did: string;
      org_description: string; landing_hide_description: boolean; landing_join_button: string;
      landing_show_members: boolean; landing_logo_url: string | null; landing_logo_data: Buffer | null;
    } | undefined;
    if (!inst) throw new IdentityError('The organization is not set up yet.', 409);

    // What the org hides on its own landing page stays out of the directory too.
    const memberCount = inst.landing_show_members !== false
      ? Number((await this.#db.query("SELECT count(*) AS n FROM app.members WHERE kind = 'human'")).rows[0].n)
      : undefined;
    // The address changes with the picture, so nobody keeps seeing the old one from a cache.
    const logoUrl = inst.landing_logo_data
      ? `${this.#publicUrl}/org-logo?v=${createHash('sha256').update(inst.landing_logo_data).digest('hex').slice(0, 12)}`
      : (inst.landing_logo_url ?? undefined);
    return {
      v: INSTANCE_LISTING_DESCRIPTOR,
      orgDid: inst.vtn_did,
      orgName: inst.org_name,
      domain: inst.domain,
      publicUrl: this.#publicUrl,
      listed,
      description: inst.landing_hide_description === true ? undefined : inst.org_description || undefined,
      joinButton: inst.landing_join_button === 'join' || inst.landing_join_button === 'apply' ? inst.landing_join_button : 'none',
      logoUrl,
      memberCount,
    };
  }

  /** Sign the listing with the org's credential-issuer key and hand it to the directory. */
  async #send(content: Omit<InstanceListingDescriptor, 'issuerDid' | 'listedAt'>): Promise<void> {
    const { vtn_identity_uuid: community } = (await this.#db.query('SELECT vtn_identity_uuid FROM app.instance WHERE id = 1')).rows[0] as { vtn_identity_uuid: string };
    const signer = await communitySigner(this.#trust.ds, community, this.#keySecret);
    const keyRow = await this.#trust.ds.get<{ public_key: Uint8Array }>(
      `SELECT k.public_key FROM keys k JOIN did_documents d ON d.uuid = k.did_document_uuid
        WHERE d.identity_uuid = ? AND d.context_type = 'community' AND k.key_type = 'ed25519'
        ORDER BY d.created_at LIMIT 1`, community,
    );
    if (!keyRow) throw new Error('The organization has no credential-issuer key.');
    const descriptor: InstanceListingDescriptor = { ...content, issuerDid: signer.issuerDid, listedAt: new Date().toISOString() };
    await this.#push(
      descriptor,
      signInstanceListing(descriptor, signer.secretKey),
      Buffer.from(new Uint8Array(keyRow.public_key)).toString('base64'),
    );
    this.#sent = JSON.stringify(content);
  }

  async #push(descriptor: InstanceListingDescriptor, signature: string, signerKey: string): Promise<void> {
    let res: Response;
    try {
      res = await fetch(`${this.#directoryUrl}/api/v1/listings`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ descriptor, signature, signerKey }),
      });
    } catch {
      throw new IdentityError('Could not reach the directory.', 502);
    }
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      let msg = '';
      try { msg = (JSON.parse(text) as { error?: string }).error ?? ''; } catch { /* not JSON */ }
      throw new IdentityError(`The directory refused the listing: ${msg || `status ${res.status}`}`, 502);
    }
  }
}