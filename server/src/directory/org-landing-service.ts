/**
 * The organization landing page — the public face of a deployed instance.
 *
 * Unlike a Space listing (which the Space itself signs), the org landing is the
 * server's own page and simply describes the organization to anyone who reaches its
 * domain: who they are (name + description, each hide-able), how to join (a short
 * note and an optional "Apply"/"Join" button), and a "Log in" link into the QR
 * sign-in. It grants nothing and admits no one: joining the org is still decided by
 * its invitations/vouchers, never by this page.
 *
 * The config lives on the single `app.instance` row and is edited by an organization
 * admin through GET/PUT on the API; `/` renders it server-side so it works for anyone.
 */
import type { Db } from '../db/sqlite.js';
import { IdentityError } from '../identity/member-identity.js';
import type { AuthedMember } from '../identity/member-service.js';
import { resizeLogoImage } from '../images.js';

export type OrgLandingButton = 'none' | 'join' | 'apply';

/** The page's content, exactly as it is served and as the admin edits it. */
export interface OrgLandingConfig {
  orgName: string;
  description: string;
  hideName: boolean;
  hideDescription: boolean;
  joinText: string;
  joinButton: OrgLandingButton;
  showMembers: boolean;
  memberCount: number;
  /** A same-origin path (`/org-logo`) for an upload, an http(s) URL for a link, or null. */
  logoUrl: string | null;
  domain: string;
  vtnDid: string | null;
}

const BUTTONS: readonly OrgLandingButton[] = ['none', 'join', 'apply'];
const MAX_DESCRIPTION = 2000;
const MAX_JOIN_TEXT = 3000;
const MAX_LOGO_BYTES = 8 * 1024 * 1024;

interface Row {
  org_name: string;
  domain: string;
  vtn_did: string | null;
  org_description: string;
  landing_hide_name: boolean;
  landing_hide_description: boolean;
  landing_join_text: string;
  landing_join_button: string;
  landing_show_members: boolean;
  landing_logo_url: string | null;
  landing_logo_data: Buffer | null;
  landing_logo_mime: string | null;
}

export class OrgLandingService {
  readonly #db: Db;

  constructor(deps: { db: Db }) {
    this.#db = deps.db;
  }

  /** Current config, or null before the instance is set up. Public. */
  async get(): Promise<OrgLandingConfig | null> {
    const r = (await this.#db.query(
      `SELECT org_name, domain, vtn_did, org_description, landing_hide_name, landing_hide_description,
              landing_join_text, landing_join_button, landing_show_members, landing_logo_url, landing_logo_data, landing_logo_mime
         FROM app.instance WHERE id = 1`,
    )).rows[0] as Row | undefined;
    if (!r) return null;
    const memberCount = Number((await this.#db.query("SELECT count(*) AS n FROM app.members WHERE kind = 'human'")).rows[0].n);
    return toConfig(r, memberCount);
  }

  /** An organization admin changes what the landing page says. */
  async update(m: AuthedMember, body: Record<string, unknown>): Promise<OrgLandingConfig> {
    if (!m.isOrgAdmin) throw new IdentityError('Only organization admins can edit the landing page.', 403);

    const description = typeof body.description === 'string' ? body.description.trim().slice(0, MAX_DESCRIPTION) : '';
    const joinText = typeof body.joinText === 'string' ? body.joinText.trim().slice(0, MAX_JOIN_TEXT) : '';
    const joinButton = BUTTONS.includes(body.joinButton as OrgLandingButton) ? (body.joinButton as OrgLandingButton) : 'none';
    const showMembers = body.showMembers !== false; // default on

    await this.#db.query(
      `UPDATE app.instance SET org_description = $1, landing_hide_name = $2, landing_hide_description = $3,
              landing_join_text = $4, landing_join_button = $5, landing_show_members = $6 WHERE id = 1`,
      [description, body.hideName === true, body.hideDescription === true, joinText, joinButton, showMembers],
    );
    return (await this.get())!;
  }

  /** Store an uploaded logo image, downscaled to at most 512×512. */
  async setLogoUpload(m: AuthedMember, body: { data?: unknown; mime?: unknown }): Promise<OrgLandingConfig> {
    if (!m.isOrgAdmin) throw new IdentityError('Only organization admins can edit the landing page.', 403);
    if (typeof body.data !== 'string' || !body.data) throw new IdentityError('data must be a base64-encoded image.');
    const raw = Buffer.from(body.data, 'base64');
    if (!raw.length || raw.length > MAX_LOGO_BYTES) throw new IdentityError('That image is too large.');
    const mime = typeof body.mime === 'string' && body.mime.startsWith('image/') ? body.mime : 'image/png';
    const out = await resizeLogoImage(raw, mime).catch(() => null);
    if (!out) throw new IdentityError('That file is not a readable image.', 400);
    await this.#db.query(
      'UPDATE app.instance SET landing_logo_data = $1, landing_logo_mime = $2, landing_logo_url = NULL WHERE id = 1',
      [out.data, out.mime],
    );
    return (await this.get())!;
  }

  /** Point the logo at an image already online (http(s) only). */
  async setLogoUrl(m: AuthedMember, body: { url?: unknown }): Promise<OrgLandingConfig> {
    if (!m.isOrgAdmin) throw new IdentityError('Only organization admins can edit the landing page.', 403);
    const url = typeof body.url === 'string' ? body.url.trim() : '';
    if (url && !/^https?:\/\//i.test(url)) throw new IdentityError('The logo must be an http(s) link.', 400);
    await this.#db.query(
      'UPDATE app.instance SET landing_logo_url = $1, landing_logo_data = NULL, landing_logo_mime = NULL WHERE id = 1',
      [url || null],
    );
    return (await this.get())!;
  }

  /** Remove the logo entirely. */
  async removeLogo(m: AuthedMember): Promise<OrgLandingConfig> {
    if (!m.isOrgAdmin) throw new IdentityError('Only organization admins can edit the landing page.', 403);
    await this.#db.query('UPDATE app.instance SET landing_logo_data = NULL, landing_logo_mime = NULL, landing_logo_url = NULL WHERE id = 1');
    return (await this.get())!;
  }

  /** The stored logo bytes and MIME, for GET /org-logo. */
  async logoBytes(): Promise<{ data: Buffer; mime: string } | null> {
    const r = (await this.#db.query('SELECT landing_logo_data, landing_logo_mime FROM app.instance WHERE id = 1')).rows[0] as
      | { landing_logo_data: Buffer | null; landing_logo_mime: string | null } | undefined;
    if (!r?.landing_logo_data) return null;
    return { data: r.landing_logo_data, mime: r.landing_logo_mime ?? 'image/png' };
  }
}

function toConfig(r: Row, memberCount: number): OrgLandingConfig {
  return {
    orgName: r.org_name,
    description: r.org_description,
    hideName: r.landing_hide_name === true,
    hideDescription: r.landing_hide_description === true,
    joinText: r.landing_join_text,
    joinButton: (BUTTONS.includes(r.landing_join_button as OrgLandingButton) ? r.landing_join_button : 'none') as OrgLandingButton,
    showMembers: r.landing_show_members !== false,
    memberCount,
    logoUrl: r.landing_logo_data ? '/org-logo' : (r.landing_logo_url ?? null),
    domain: r.domain,
    vtnDid: r.vtn_did,
  };
}