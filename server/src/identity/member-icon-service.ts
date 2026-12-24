/**
 * How a member appears in this organization, and the membership card they can present.
 *
 * Icon: a picture they uploaded or linked to, else their initials on a colour they
 * chose. It belongs to this organization only, like their name here. An uploaded
 * picture is served under a random name that changes with each upload, because an
 * image tag cannot sign in; the name is only given to members.
 *
 * Card: showing it makes a link that works for a few minutes. Whoever opens it sees,
 * from the organization's own server, that this person is a member right now. The link
 * holds nothing about the person, and nothing is stored.
 */
import { randomBytes } from 'node:crypto';
import { ICON_COLORS, type MemberIcon } from '@coactos/client-core/profiles';
import type { Db } from '../db/sqlite.js';
import { squarePicture } from '../images.js';
import { IdentityError } from './member-identity.js';
import type { AuthedMember } from './member-service.js';

const MAX_PICTURE_BYTES = 2 * 1024 * 1024;
export const CARD_TTL_MS = 5 * 60_000;

export function iconOf(m: { icon_color?: unknown; picture_id?: unknown; picture_url?: unknown }): MemberIcon {
  return {
    color: (m.icon_color as string | null) ?? null,
    picture: m.picture_id ? `/member-picture/${m.picture_id as string}` : (m.picture_url as string | null) ?? null,
  };
}

export interface MembershipCard { orgName: string; displayName: string; did: string; joinedAt: Date; isOrgAdmin: boolean; icon: MemberIcon; expiresAt: Date }

export class MemberIconService {
  readonly #db: Db;
  readonly #publicUrl: string;
  /** Cards being shown now: random id → whose, and until when. */
  readonly #cards = new Map<string, { identityUuid: string; expiresAt: number }>();

  constructor(deps: { db: Db; publicUrl: string }) {
    this.#db = deps.db;
    this.#publicUrl = deps.publicUrl.replace(/\/+$/, '');
  }

  /** Set the colour, a new picture (base64) or a link to one, or remove the picture. */
  async set(m: AuthedMember, body: { color?: unknown; data?: unknown; url?: unknown; removePicture?: unknown }): Promise<{ icon: MemberIcon }> {
    const put = (sql: string, ...values: unknown[]) => this.#db.query(`UPDATE app.members SET ${sql} WHERE identity_uuid = $1`, [m.identityUuid, ...values]);
    // Check everything before changing anything.
    if (body.color !== undefined && !(ICON_COLORS as readonly unknown[]).includes(body.color)) throw new IdentityError('Pick one of the colours offered.');
    let url: string | null = null;
    if (body.url !== undefined) {
      try {
        const u = new URL(String(body.url).trim());
        if (u.protocol !== 'https:' || u.username || u.password || u.href.length > 2000) throw new Error('not usable');
        url = u.href;
      } catch { throw new IdentityError('The link to your picture must start with https://.'); }
    }
    let picture: { data: Buffer; mime: string } | null = null;
    if (body.data !== undefined) {
      const raw = typeof body.data === 'string' ? Buffer.from(body.data, 'base64') : Buffer.alloc(0);
      if (raw.length > MAX_PICTURE_BYTES) throw new IdentityError('That picture is too large.', 413);
      picture = await squarePicture(raw).catch(() => null);
      if (!picture) throw new IdentityError('That file is not a PNG or JPEG picture of up to 4096 × 4096.');
    }
    if (body.color !== undefined) await put('icon_color = $2', body.color);
    if (picture) {
      await put('picture_id = $2, picture_data = $3, picture_mime = $4, picture_url = NULL', randomBytes(18).toString('base64url'), picture.data, picture.mime);
    } else if (url || body.removePicture === true) {
      await put('picture_id = NULL, picture_data = NULL, picture_mime = NULL, picture_url = $2', url);
    }
    const row = (await this.#db.query('SELECT icon_color, picture_id, picture_url FROM app.members WHERE identity_uuid = $1', [m.identityUuid])).rows[0];
    return { icon: iconOf(row) };
  }

  async pictureBytes(id: string): Promise<{ data: Buffer; mime: string } | null> {
    const r = (await this.#db.query('SELECT picture_data, picture_mime FROM app.members WHERE picture_id = $1', [id])).rows[0];
    return r?.picture_data ? { data: Buffer.from(r.picture_data), mime: r.picture_mime as string } : null;
  }

  /** Start showing the member's card: a link for the next few minutes. The one shown before stops working. */
  present(m: AuthedMember, now = Date.now()): { url: string; expiresAt: Date } {
    for (const [id, c] of this.#cards) if (c.expiresAt <= now || c.identityUuid === m.identityUuid) this.#cards.delete(id);
    const id = randomBytes(18).toString('base64url');
    this.#cards.set(id, { identityUuid: m.identityUuid, expiresAt: now + CARD_TTL_MS });
    return { url: `${this.#publicUrl}/card/${id}`, expiresAt: new Date(now + CARD_TTL_MS) };
  }

  /** What the person looking at the card sees; null once it is no longer valid, or its owner no longer a member. */
  async card(id: string, now = Date.now()): Promise<MembershipCard | null> {
    const c = this.#cards.get(id);
    if (!c || c.expiresAt <= now) return null;
    // Whether they are still a member is asked every time, as when they sign in.
    const m = (await this.#db.query(
      `SELECT m.did, m.display_name, m.joined_at, m.is_org_admin, m.icon_color, m.picture_id, m.picture_url, i.org_name
         FROM app.members m LEFT JOIN app.member_contexts x USING (identity_uuid) CROSS JOIN app.instance i
        WHERE m.identity_uuid = $1 AND i.id = 1 AND (x.identity_uuid IS NULL OR x.revoked_at IS NULL)`, [c.identityUuid],
    )).rows[0];
    if (!m) return null;
    return {
      orgName: m.org_name as string, displayName: m.display_name as string, did: m.did as string, joinedAt: m.joined_at as Date,
      isOrgAdmin: Boolean(m.is_org_admin), icon: iconOf(m), expiresAt: new Date(c.expiresAt),
    };
  }
}
