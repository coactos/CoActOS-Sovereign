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

export type OrgLandingButton = 'none' | 'join' | 'apply';

/** The page's content, exactly as it is served and as the admin edits it. */
export interface OrgLandingConfig {
  orgName: string;
  description: string;
  hideName: boolean;
  hideDescription: boolean;
  joinText: string;
  joinButton: OrgLandingButton;
  joinUrl: string;
  domain: string;
  vtnDid: string | null;
}

const BUTTONS: readonly OrgLandingButton[] = ['none', 'join', 'apply'];
const MAX_DESCRIPTION = 2000;
const MAX_JOIN_TEXT = 3000;
const MAX_JOIN_URL = 500;

interface Row {
  org_name: string;
  domain: string;
  vtn_did: string | null;
  org_description: string;
  landing_hide_name: boolean;
  landing_hide_description: boolean;
  landing_join_text: string;
  landing_join_button: string;
  landing_join_url: string;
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
              landing_join_text, landing_join_button, landing_join_url
         FROM app.instance WHERE id = 1`,
    )).rows[0] as Row | undefined;
    return r ? toConfig(r) : null;
  }

  /** An organization admin changes what the landing page says. */
  async update(m: AuthedMember, body: Record<string, unknown>): Promise<OrgLandingConfig> {
    if (!m.isOrgAdmin) throw new IdentityError('Only organization admins can edit the landing page.', 403);

    const description = typeof body.description === 'string' ? body.description.trim().slice(0, MAX_DESCRIPTION) : '';
    const joinText = typeof body.joinText === 'string' ? body.joinText.trim().slice(0, MAX_JOIN_TEXT) : '';
    const joinUrl = typeof body.joinUrl === 'string' ? body.joinUrl.trim().slice(0, MAX_JOIN_URL) : '';
    const joinButton = BUTTONS.includes(body.joinButton as OrgLandingButton) ? (body.joinButton as OrgLandingButton) : 'none';

    await this.#db.query(
      `UPDATE app.instance SET org_description = $1, landing_hide_name = $2, landing_hide_description = $3,
              landing_join_text = $4, landing_join_button = $5, landing_join_url = $6 WHERE id = 1`,
      [description, body.hideName === true, body.hideDescription === true, joinText, joinButton, joinUrl],
    );
    return (await this.get())!;
  }
}

function toConfig(r: Row): OrgLandingConfig {
  return {
    orgName: r.org_name,
    description: r.org_description,
    hideName: r.landing_hide_name === true,
    hideDescription: r.landing_hide_description === true,
    joinText: r.landing_join_text,
    joinButton: (BUTTONS.includes(r.landing_join_button as OrgLandingButton) ? r.landing_join_button : 'none') as OrgLandingButton,
    joinUrl: r.landing_join_url,
    domain: r.domain,
    vtnDid: r.vtn_did,
  };
}