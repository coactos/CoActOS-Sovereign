/**
 * Repository: personhood_events table.
 *
 * Personhood is a ceremony with its own audit trail, not a bare flag.
 */

import type { DataSource } from '../data-source.js';
import { generateUuid } from '../uuid-helpers.js';

export type PersonhoodEvent = 'challenged' | 'asserted' | 'revoked';

export interface PersonhoodEventRow {
  id: number;
  membershipId: number;
  event: PersonhoodEvent;
  reason: string | null;
  actorIdentityId: number | null;
  occurredAt: number | null;
}

export interface CreatePersonhoodEventInput {
  membershipId: number;
  event: PersonhoodEvent;
  reason?: string;
  actorIdentityId?: number;
}

interface RawRow {
  id: number;
  membership_id: number;
  event: PersonhoodEvent;
  reason: string | null;
  actor_identity_id: number | null;
  occurred_at: number | null;
}

function rowToEvent(row: RawRow): PersonhoodEventRow {
  return {
    id: row.id,
    membershipId: row.membership_id,
    event: row.event,
    reason: row.reason,
    actorIdentityId: row.actor_identity_id,
    occurredAt: row.occurred_at,
  };
}

export async function create(db: DataSource, input: CreatePersonhoodEventInput): Promise<number> {
  // Resolve membership_uuid from memberships table (NOT NULL in migration 0006).
  let membershipUuid = '00000000-0000-0000-0000-000000000000';
  if (input.membershipId > 0) {
    const mrow = await db.get<{ uuid: string }>('SELECT uuid FROM memberships WHERE id = ?', input.membershipId);
    if (mrow) membershipUuid = mrow.uuid;
  }

  const result = await db.run(
    `INSERT INTO personhood_events (membership_id, membership_uuid, event, reason, actor_identity_id, uuid, occurred_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    input.membershipId,
    membershipUuid,
    input.event,
    input.reason ?? null,
    input.actorIdentityId ?? null,
    generateUuid(),
    Math.floor(Date.now() / 1000),
  );
  return Number(result.lastInsertRowid);
}

export async function findById(db: DataSource, id: number): Promise<PersonhoodEventRow | null> {
  const row = await db.get<RawRow>('SELECT * FROM personhood_events WHERE id = ?', id);
  return row ? rowToEvent(row) : null;
}

export async function findForMembership(
  db: DataSource,
  membershipId: number,
): Promise<PersonhoodEventRow[]> {
  const rows = await db.all<RawRow>('SELECT * FROM personhood_events WHERE membership_id = ? ORDER BY id', membershipId);
  return rows.map(rowToEvent);
}