/**
 * An org can opt in to the public instance directory. The listing is signed by
 * the org's credential-issuer (C-DID) key — the same approach as a Space listing
 * (`space-directory-service.ts`) — and pushed to the standalone directory
 * registry pointed at by `COACTOS_DIRECTORY_URL`.
 */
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

const toIso = (d: Date | string): string => (d instanceof Date ? d.toISOString() : String(d));

export class InstanceListingService {
  readonly #db: Db;
  readonly #trust: TrustDb;
  readonly #publicUrl: string;
  readonly #keySecret: string;
  readonly #directoryUrl: string | null;

  constructor(deps: { db: Db; trust: TrustDb; publicUrl: string; keySecret: string; directoryUrl?: string }) {
    this.#db = deps.db;
    this.#trust = deps.trust;
    this.#publicUrl = deps.publicUrl.replace(/\/+$/, '');
    this.#keySecret = deps.keySecret;
    this.#directoryUrl = deps.directoryUrl?.replace(/\/+$/, '') || null;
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
    const { descriptor, signature, signerKey } = await this.#signed(true);
    await this.#push(descriptor, signature, signerKey);
    await this.#db.query('UPDATE app.instance SET directory_listed = true, directory_listed_at = now() WHERE id = 1');
    return this.view();
  }

  async unlist(m: AuthedMember): Promise<InstanceListingView> {
    if (!m.isOrgAdmin) throw new IdentityError('Only organization admins can unlist the organization.', 403);
    this.#requireDirectory();
    if (!(await this.view()).listed) throw new IdentityError('This organization is not listed.', 404);
    const { descriptor, signature, signerKey } = await this.#signed(false);
    await this.#push(descriptor, signature, signerKey);
    await this.#db.query('UPDATE app.instance SET directory_listed = false, directory_listed_at = NULL WHERE id = 1');
    return this.view();
  }

  #requireDirectory(): void {
    if (!this.#directoryUrl) throw new IdentityError('No public directory is configured for this instance.', 409);
  }

  async #signed(listed: boolean) {
    const inst = (await this.#db.query(
      'SELECT org_name, domain, vtn_did, vtn_identity_uuid, org_description, landing_join_button, landing_logo_url, landing_logo_data FROM app.instance WHERE id = 1',
    )).rows[0] as {
      org_name: string; domain: string; vtn_did: string; vtn_identity_uuid: string;
      org_description: string; landing_join_button: string;
      landing_logo_url: string | null; landing_logo_data: Buffer | null;
    } | undefined;
    if (!inst) throw new IdentityError('The organization is not set up yet.', 409);

    const signer = await communitySigner(this.#trust.ds, inst.vtn_identity_uuid, this.#keySecret);
    const keyRow = await this.#trust.ds.get<{ public_key: Uint8Array }>(
      `SELECT k.public_key FROM keys k JOIN did_documents d ON d.uuid = k.did_document_uuid
        WHERE d.identity_uuid = ? AND d.context_type = 'community' AND k.key_type = 'ed25519'
        ORDER BY d.created_at LIMIT 1`, inst.vtn_identity_uuid,
    );
    if (!keyRow) throw new Error('The organization has no credential-issuer key.');

    const joinButton: InstanceListingDescriptor['joinButton'] =
      inst.landing_join_button === 'join' || inst.landing_join_button === 'apply' ? inst.landing_join_button : 'none';
    const logoUrl = inst.landing_logo_data
      ? `${this.#publicUrl}/org-logo`
      : (inst.landing_logo_url ?? undefined);
    const descriptor: InstanceListingDescriptor = {
      v: INSTANCE_LISTING_DESCRIPTOR,
      orgDid: inst.vtn_did,
      issuerDid: signer.issuerDid,
      orgName: inst.org_name,
      domain: inst.domain,
      publicUrl: this.#publicUrl,
      listed,
      listedAt: new Date().toISOString(),
      description: inst.org_description || undefined,
      joinButton,
      logoUrl,
    };
    return {
      descriptor,
      signature: signInstanceListing(descriptor, signer.secretKey),
      signerKey: Buffer.from(new Uint8Array(keyRow.public_key)).toString('base64'),
    };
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