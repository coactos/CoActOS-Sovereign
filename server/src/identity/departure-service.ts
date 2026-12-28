/**
 * Leaving the organization, or being removed from it.
 *
 * First their membership credential is revoked, which is what lets a person in, and with it go linked
 * browsers and the invitations they made.
 * Then what they held ends, piece by piece, each safe to do twice. If a piece fails the rest still
 * happens, and it is tried again every hour and before they can join again.
 * What they did stays on record under their name, unless they delete their identity: then their name goes too,
 * with everything they wrote in chats and kept here for themselves. What they signed can't be changed.
 * Someone who no longer has the app can ask an admin for the same, once they are out.
 */
import type { DeparturePreview, FormerMember } from '@coactos/client-core';
import type { Db } from '../db/sqlite.js';
import type { MembershipRegistry } from '../trust/membership-registry.js';
import { canAccessCircle } from '../circles/circle-access.js';
import type { GovernanceService } from '../governance/governance-service.js';
import type { NotificationService } from '../notifications/notification-service.js';
import type { AuthedMember } from './member-service.js';
import { IdentityError } from './member-identity.js';

export interface Leaver { identityUuid: string; did: string; displayName: string; /** Who removed them; themselves when they left. */ by: string; reason: string }
export type DeparturePart = [name: string, end: (who: Leaver) => Promise<unknown>];

interface Deps {
  db: Db;
  registry: MembershipRegistry;
  governance: GovernanceService;
  notifications: NotificationService;
  /** What ends, in order, once the membership credential is revoked. */
  parts: DeparturePart[];
  /** What goes as well when they delete their identity. */
  erase: DeparturePart[];
}

export const ERASED_NAME = 'Deleted member';

export class DepartureService {
  readonly #d: Deps;
  readonly #running = new Map<string, Promise<boolean>>();
  constructor(deps: Deps) { this.#d = deps; }

  /** What would happen, for whoever is about to decide. Groups they may not open are only counted. */
  async preview(m: AuthedMember, did: string): Promise<DeparturePreview> {
    const t = await this.#target(m, did);
    const { db } = this.#d;
    const agents = (await db.query(
      `SELECT g.name, EXISTS (SELECT 1 FROM app.agent_hosting h WHERE h.identity_uuid = g.identity_uuid) AS hosted
         FROM app.agents g JOIN app.agent_sponsorships s ON s.identity_uuid = g.identity_uuid AND s.status = 'active'
        WHERE s.sponsor = $1 AND g.status = 'admitted' ORDER BY lower(g.name)`, [t.identityUuid],
    )).rows;
    const alone = (await db.query(
      `SELECT c.id, c.name FROM app.circle_members cm JOIN app.circles c ON c.id = cm.circle_id
        WHERE cm.identity_uuid = $1 AND c.archived_at IS NULL AND NOT EXISTS (
          SELECT 1 FROM app.circle_members o JOIN app.members p ON p.identity_uuid = o.identity_uuid
           WHERE o.circle_id = c.id AND o.identity_uuid <> $1 AND p.kind = 'human') ORDER BY lower(c.name)`, [t.identityUuid],
    )).rows;
    const closes: string[] = [];
    let closesHidden = 0;
    for (const c of alone) {
      if (await canAccessCircle(db, m, c.id)) closes.push(c.name);
      else closesHidden += 1;
    }
    const n = async (sql: string) => (await db.query(sql, [t.identityUuid])).rows[0].n as number;
    const self = t.identityUuid === m.identityUuid;
    return {
      did: t.did, displayName: t.displayName,
      endsAgents: agents.filter((a) => !a.hosted).map((a) => a.name), orphansAgents: agents.filter((a) => a.hosted).map((a) => a.name),
      closes, closesHidden,
      roles: await n("SELECT count(*)::int AS n FROM app.role_assignments WHERE identity_uuid = $1 AND status = 'accepted'"),
      renewals: await n("SELECT count(DISTINCT subscription)::int AS n FROM app.payments WHERE payer = $1 AND renewal = 'on'"),
      /** Only the person themself is told what the server still keeps of their own. */
      kept: self ? await n('SELECT count(*)::int AS n FROM app.documents WHERE created_by = $1 AND circle_id IS NULL') : 0,
    };
  }

  async remove(m: AuthedMember, did: string) {
    if (did === m.did) throw new IdentityError('To leave yourself, use “Leave” on your own card.', 409);
    return this.#go(m, did);
  }

  async leave(m: AuthedMember, erase = false) {
    if (m.deviceId) throw new IdentityError('Leave the organization from your phone.', 403);
    return this.#go(m, m.did, erase);
  }

  /** Those who left or were removed and still have their name here, latest first. */
  async former(m: AuthedMember): Promise<{ former: FormerMember[] }> {
    this.#admin(m);
    const rows = (await this.#d.db.query(
      `SELECT m.did, m.display_name, m.left_at, m.left_by = m.identity_uuid AS own, b.display_name AS by_name
         FROM app.members m LEFT JOIN app.members b ON b.identity_uuid = m.left_by
        WHERE m.kind = 'former' AND m.erased_at IS NULL ORDER BY m.left_at DESC`,
    )).rows;
    return { former: rows.map((r) => ({ did: r.did, displayName: r.display_name, leftAt: r.left_at, removedBy: r.own ? null : r.by_name ?? null })) };
  }

  /** What deleting their identity would have done, for someone who can't do it in the app any more. */
  async erase(m: AuthedMember, did: string) {
    this.#admin(m);
    const { db } = this.#d;
    const find = async () => (await db.query("SELECT identity_uuid, did, display_name, left_by FROM app.members WHERE did = $1 AND kind = 'former' AND erased_at IS NULL", [did])).rows[0];
    const r = await find();
    if (!r) throw new IdentityError('Only someone who left or was removed can be deleted, and only once.', 404);
    // What is still ending must not count as done before the rest is deleted.
    await this.#running.get(r.identity_uuid);
    const done = await db.query("UPDATE app.members SET erased_at = now(), left_done_at = NULL WHERE identity_uuid = $1 AND kind = 'former' AND erased_at IS NULL", [r.identity_uuid]);
    if (!done.rowCount) throw new IdentityError('Only someone who left or was removed can be deleted, and only once.', 404);
    const complete = await this.#finish({
      identityUuid: r.identity_uuid, did: r.did, displayName: r.display_name, by: r.left_by,
      reason: r.left_by === r.identity_uuid ? 'left the organization' : 'removed from the organization',
    });
    const admins = (await db.query('SELECT identity_uuid FROM app.members WHERE is_org_admin')).rows.map((x) => x.identity_uuid as string);
    await this.#d.notifications.notify(admins, { kind: 'org.left', title: `${m.displayName} deleted a former member’s data`, body: 'Their name and what they wrote in chats are gone.', link: 'members', actor: m.identityUuid });
    return { erased: true, complete };
  }

  #admin(m: AuthedMember): void {
    if (!m.isOrgAdmin) throw new IdentityError('Only organization admins can do this.', 403);
  }

  async #target(m: AuthedMember, did: string): Promise<Leaver> {
    const self = did === m.did;
    if (!self) await this.#d.governance.require(m, 'org.remove', null);
    const r = (await this.#d.db.query("SELECT identity_uuid, did, display_name, kind, is_org_admin FROM app.members WHERE did = $1 AND kind <> 'former'", [did])).rows[0];
    if (!r) throw new IdentityError('No such member.', 404);
    if (r.kind !== 'human') throw new IdentityError('This is an AI agent. End it from its own page.', 409);
    if (r.is_org_admin && !self) throw new IdentityError(`${r.display_name} is an admin of the organization. They have to stop being one before they can be removed.`, 409);
    if (r.is_org_admin && !(await this.#d.db.query("SELECT 1 FROM app.members WHERE is_org_admin AND kind = 'human' AND identity_uuid <> $1", [r.identity_uuid])).rowCount) {
      throw new IdentityError('You are the only admin of this organization. Make someone else an admin before you leave.', 409);
    }
    return { identityUuid: r.identity_uuid, did: r.did, displayName: r.display_name, by: m.identityUuid, reason: self ? 'left the organization' : 'removed from the organization' };
  }

  async #go(m: AuthedMember, did: string, erase = false) {
    const { db, registry } = this.#d;
    const t = await registry.serial(async () => {
      const who = await this.#target(m, did);
      await this.#shutOut(who, m, erase);
      return who;
    });
    const complete = await this.#finish(t);
    if (t.by === t.identityUuid) {
      const admins = (await db.query('SELECT identity_uuid FROM app.members WHERE is_org_admin')).rows.map((x) => x.identity_uuid as string);
      await this.#d.notifications.notify(admins, { kind: 'org.left', title: erase ? 'A member deleted their identity' : `${t.displayName} left the organization`, body: erase ? 'Their name and what they wrote in chats are gone.' : 'What they did stays on record under their name.', link: 'members', actor: t.identityUuid });
    }
    return { left: true, complete };
  }

  /** The credential first: from here on they are let in nowhere, whatever happens to the rest. */
  async #shutOut(t: Leaver, m: AuthedMember, erase: boolean) {
    const { db, registry } = this.#d;
    await registry.end({ circleId: null, identityUuid: t.identityUuid, member: { did: t.did, name: t.displayName }, by: { did: m.did, name: m.displayName }, reason: t.reason });
    const c = await db.connect();
    try {
      await c.query('BEGIN');
      const r = await c.query("UPDATE app.members SET kind = 'former', is_org_admin = false, left_at = now(), left_by = $2, left_done_at = NULL, erased_at = CASE WHEN $3 THEN now() END WHERE identity_uuid = $1 AND kind = 'human'", [t.identityUuid, t.by, erase]);
      if (!r.rowCount) throw new IdentityError('No such member.', 404);
      await c.query('UPDATE app.member_contexts SET revoked_at = now() WHERE identity_uuid = $1 AND revoked_at IS NULL', [t.identityUuid]);
      await c.query('UPDATE app.linked_devices SET revoked_at = now() WHERE identity_uuid = $1 AND revoked_at IS NULL', [t.identityUuid]);
      await c.query('UPDATE app.invites SET revoked_at = now() WHERE created_by = $1 AND revoked_at IS NULL', [t.identityUuid]);
      await c.query('DELETE FROM app.agent_links WHERE sponsor = $1', [t.identityUuid]);
      await c.query('COMMIT');
    } catch (err) {
      await c.query('ROLLBACK').catch(() => {});
      throw err;
    } finally { c.release(); }
  }

  /** End what they held. Says whether all of it has ended. */
  #finish(t: Leaver): Promise<boolean> {
    const now = this.#running.get(t.identityUuid);
    if (now) return now;
    const p = (async () => {
      let ok = true;
      const erased = Boolean((await this.#d.db.query('SELECT erased_at FROM app.members WHERE identity_uuid = $1', [t.identityUuid])).rows[0]?.erased_at);
      const parts: DeparturePart[] = [...this.#d.parts, ['profile', () => this.#endProfile(t)], ...(erased ? [...this.#d.erase, ['name', () => this.#eraseOwn(t)] as DeparturePart] : [])];
      for (const [name, end] of parts) {
        try { await end(t); } catch (err) {
          ok = false;
          console.error(`[members] could not end the ${name} of someone who left:`, (err as Error).message);
        }
      }
      if (ok) await this.#d.db.query("UPDATE app.members SET left_done_at = now() WHERE identity_uuid = $1 AND kind = 'former'", [t.identityUuid]);
      return ok;
    })().finally(() => this.#running.delete(t.identityUuid));
    this.#running.set(t.identityUuid, p);
    return p;
  }

  async #endProfile(t: Leaver) {
    const { db } = this.#d;
    // What they chose to show here goes with them.
    await db.query('DELETE FROM app.member_profiles WHERE identity_uuid = $1', [t.identityUuid]);
    await db.query('DELETE FROM app.member_skills WHERE identity_uuid = $1', [t.identityUuid]);
    await db.query('UPDATE app.members SET picture_id = NULL, picture_url = NULL, picture_data = NULL, picture_mime = NULL WHERE identity_uuid = $1', [t.identityUuid]);
    await db.query("UPDATE app.space_petitions SET status = 'withdrawn', decided_at = now() WHERE requester_uuid = $1 AND status = 'pending'", [t.identityUuid]);
  }

  async #eraseOwn(t: Leaver) {
    const { db } = this.#d;
    await db.query('DELETE FROM app.documents WHERE created_by = $1 AND circle_id IS NULL', [t.identityUuid]);
    for (const own of ['personal_assets', 'member_relationships', 'notifications']) await db.query(`DELETE FROM app.${own} WHERE identity_uuid = $1`, [t.identityUuid]);
    await db.query('UPDATE app.members SET display_name = $2 WHERE identity_uuid = $1', [t.identityUuid, ERASED_NAME]);
  }

  /** Every hour, and for one person before they join again: finish what was interrupted. */
  async tick(only?: string): Promise<boolean> {
    const rows = (await this.#d.db.query(
      `SELECT identity_uuid, did, display_name, left_by FROM app.members WHERE kind = 'former' AND left_done_at IS NULL ${only ? 'AND identity_uuid = $1' : ''}`, only ? [only] : [],
    )).rows;
    let ok = true;
    for (const r of rows) {
      ok = await this.#finish({
        identityUuid: r.identity_uuid, did: r.did, displayName: r.display_name, by: r.left_by,
        reason: r.left_by === r.identity_uuid ? 'left the organization' : 'removed from the organization',
      }) && ok;
    }
    return ok;
  }
}
