/**
 * Copies of a member's Personal Space assets left on the server by earlier versions:
 * phones used to send them, and a linked browser could add links. Assets now stay on
 * the phone; these rows are kept, unchanged, and shown to their owner only.
 */
import type { AuthedMember } from '../identity/member-service.js';
import type { Db } from '../db/sqlite.js';

export class PersonalSpaceService {
  readonly #db: Db;
  constructor(deps: { db: Db }) { this.#db = deps.db; }

  async list(m: AuthedMember) {
    const rows = (await this.#db.query(
      `SELECT id, kind, name, content_ref, content_digest, mime, binding, status, version, created_at, updated_at
         FROM app.personal_assets WHERE identity_uuid = $1 AND status <> 'deleted' ORDER BY lower(name)`, [m.identityUuid],
    )).rows;
    return { assets: rows.map((a) => this.#shape(a)) };
  }

  #shape(a: Record<string, unknown>) {
    return {
      id: a.id, kind: a.kind, name: a.name, contentRef: a.content_ref, contentDigest: a.content_digest, mime: a.mime,
      binding: a.binding, status: a.status, version: a.version, createdAt: a.created_at, updatedAt: a.updated_at,
    };
  }
}
