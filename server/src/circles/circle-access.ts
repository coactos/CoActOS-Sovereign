/**
 * Who may open a circle (a Space, or a team or project inside one): its direct
 * members and organization admins. Everything that belongs to a circle checks
 * this first.
 *
 * It is not one of the configurable governance rules and comes before them: a
 * rule decides which members may do something, never who is let in. Being in a
 * circle does not open the circles above or below it.
 *
 * People named on one item (a decision's participants, a vote's voters, an
 * agreement's signers, someone offered a role) may use that item without this
 * access; the services that own those items allow for it.
 */
import type { Db } from '../db/sqlite.js';
import { IdentityError } from '../identity/member-identity.js';
import type { AuthedMember } from '../identity/member-service.js';

type Viewer = Pick<AuthedMember, 'identityUuid' | 'isOrgAdmin'>;

export async function canAccessCircle(db: Db, m: Viewer, circleId: string): Promise<boolean> {
  if (m.isOrgAdmin) return true;
  const r = await db.query('SELECT 1 FROM app.circle_members WHERE circle_id = $1 AND identity_uuid = $2', [circleId, m.identityUuid]);
  return r.rowCount > 0;
}

/** 404 for a circle that does not exist, 403 for one the member may not open. */
export async function requireCircleAccess(db: Db, m: Viewer, circleId: string): Promise<void> {
  if (!(await db.query('SELECT 1 FROM app.circles WHERE id = $1', [circleId])).rowCount) throw new IdentityError('No such group.', 404);
  if (!(await canAccessCircle(db, m, circleId))) throw new IdentityError('You are not a member of this group.', 403);
}

/**
 * SQL: `column` (a circle id) is the organization's (NULL) or a circle the
 * viewer may open. `me` and `admin` are the parameters holding the viewer's
 * identity_uuid and whether they are an organization admin.
 */
export function openCircleSql(column: string, me: string, admin: string): string {
  return `(${column} IS NULL OR ${admin} OR EXISTS (SELECT 1 FROM app.circle_members oc WHERE oc.circle_id = ${column} AND oc.identity_uuid = ${me}))`;
}
