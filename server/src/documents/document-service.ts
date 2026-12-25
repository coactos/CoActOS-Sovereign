/**
 * Documents (D-34, ported from the SaaS and re-keyed to Sovereign).
 *
 * A document is rich, co-editable markdown text on the instance. A Space/group
 * document is scoped to a circle (the `documents` Space module) and shared by its
 * members; a personal document (`circle_id` is NULL) was written by an
 * earlier app and is private to its creator; new ones stay on the phone. Every change appends a document_events
 * row — the activity log — so a document's history is visible and verifiable.
 */
import { randomUUID } from 'node:crypto';
import { IdentityError } from '../identity/member-identity.js';
import type { AuthedMember } from '../identity/member-service.js';
import type { Db } from '../db/sqlite.js';
import type { GovernanceService } from '../governance/governance-service.js';
import type { DocumentType } from '@coactos/client-core/documents';

const TYPES = new Set(['note', 'meeting_notes', 'specification', 'report', 'guideline', 'reference', 'plan', 'other']);
/** The AI agent that drafted it, if one did. */
const DRAFTED_BY = "(SELECT a.display_name FROM app.members a WHERE a.identity_uuid = d.created_by AND a.kind = 'ai_agent') AS drafted_by";
const KINDS = new Set(['created', 'updated']);

export class DocumentService {
  readonly #db: Db;
  readonly #gov: GovernanceService;

  constructor(deps: { db: Db; governance: GovernanceService }) {
    this.#db = deps.db;
    this.#gov = deps.governance;
  }

  // ── listing ───────────────────────────────────────────────────────────────

  async listGroup(m: AuthedMember, circleId: string): Promise<{ documents: unknown[] }> {
    await this.#assertCircleMember(circleId, m);
    const rows = (await this.#db.query(
      `SELECT d.*, m.display_name AS updated_by_name, ${DRAFTED_BY}
         FROM app.documents d LEFT JOIN app.members m ON m.identity_uuid = d.updated_by
        WHERE d.circle_id = $1 ORDER BY d.updated_at DESC`, [circleId],
    )).rows;
    return { documents: rows.map((r) => summarize(r)) };
  }

  async listPersonal(m: AuthedMember): Promise<{ documents: unknown[] }> {
    const rows = (await this.#db.query(
      `SELECT d.*, null AS updated_by_name FROM app.documents d
        WHERE d.circle_id IS NULL AND d.created_by = $1 ORDER BY d.updated_at DESC`, [m.identityUuid],
    )).rows;
    return { documents: rows.map((r) => summarize(r)) };
  }

  // ── create ────────────────────────────────────────────────────────────────

  async create(m: AuthedMember, circleId: string, body: Record<string, unknown>) {
    await this.#assertCircleMember(circleId, m);
    const { title, description, content, docType, tags } = this.#fields(body);
    const id = randomUUID();
    const client = await this.#db.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `INSERT INTO app.documents (id, circle_id, title, description, content, doc_type, tags, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [id, circleId, title, description, content, docType, JSON.stringify(tags), m.identityUuid],
      );
      await this.#event(client, id, m.identityUuid, 'created', 'Created.');
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
    return this.get(m, id);
  }

  // ── read ──────────────────────────────────────────────────────────────────

  async get(m: AuthedMember, docId: string): Promise<{ document: unknown }> {
    const d = (await this.#db.query(`SELECT d.*, ${DRAFTED_BY} FROM app.documents d WHERE d.id = $1`, [docId])).rows[0];
    if (!d) throw new IdentityError('No such document.', 404);
    await this.#assertMayAccess(m, d);
    return { document: detail(d) };
  }

  async events(m: AuthedMember, docId: string): Promise<{ events: unknown[] }> {
    const d = (await this.#db.query('SELECT * FROM app.documents WHERE id = $1', [docId])).rows[0];
    if (!d) throw new IdentityError('No such document.', 404);
    await this.#assertMayAccess(m, d);
    const rows = (await this.#db.query(
      `SELECT e.id, e.document_id, e.kind, e.at, e.note, m.display_name AS actor_display_name
         FROM app.document_events e LEFT JOIN app.members m ON m.identity_uuid = e.actor
        WHERE e.document_id = $1 ORDER BY e.at DESC, e.id DESC`, [docId],
    )).rows;
    return {
      events: rows.map((r) => ({
        id: r.id, documentId: r.document_id, actorDisplayName: r.actor_display_name ?? null,
        kind: r.kind, at: iso(r.at), note: r.note,
      })),
    };
  }

  // ── update & delete ───────────────────────────────────────────────────────

  async update(m: AuthedMember, docId: string, body: Record<string, unknown>) {
    const d = (await this.#db.query('SELECT * FROM app.documents WHERE id = $1', [docId])).rows[0];
    if (!d) throw new IdentityError('No such document.', 404);
    await this.#assertMayAccess(m, d);

    const updates: string[] = [];
    const vals: unknown[] = [];
    const set = (col: string, v: unknown) => { vals.push(v); updates.push(`${col} = $${vals.length + 1}`); };

    if (body.title !== undefined) set('title', text(body.title, 'title', 1, 200));
    if (body.description !== undefined) set('description', text(body.description, 'description', 0, 4000));
    if (body.content !== undefined) set('content', body.content === null ? '' : text(body.content, 'content', 0, 200_000));
    if (body.docType !== undefined) set('doc_type', docType(body.docType));
    if (body.tags !== undefined) set('tags', JSON.stringify(tagList(body.tags)));
    if (!updates.length) return this.get(m, docId);

    updates.push('version = version + 1', 'updated_at = now()');
    set('updated_by', m.identityUuid);
    await this.#db.query(`UPDATE app.documents SET ${updates.join(', ')} WHERE id = $1`, [docId, ...vals]);
    await this.#event(this.#db, docId, m.identityUuid, 'updated', 'Edited the document.');
    return this.get(m, docId);
  }

  async remove(m: AuthedMember, docId: string) {
    const d = (await this.#db.query('SELECT * FROM app.documents WHERE id = $1', [docId])).rows[0];
    if (!d) throw new IdentityError('No such document.', 404);
    // Group documents: a circle admin, or the creator. Personal: the owner.
    if (d.circle_id) {
      const owner = d.created_by === m.identityUuid;
      if (!owner) await this.#gov.require(m, 'group.edit', d.circle_id as string);
      const cm = await this.#db.query('SELECT 1 FROM app.circle_members WHERE circle_id = $1 AND identity_uuid = $2', [d.circle_id, m.identityUuid]);
      if (!cm.rowCount) throw new IdentityError('You are not a member of this group.', 403);
    } else if (d.created_by !== m.identityUuid) {
      throw new IdentityError('This document is private.', 403);
    }
    const r = await this.#db.query('DELETE FROM app.documents WHERE id = $1', [docId]);
    if (!r.rowCount) throw new IdentityError('No such document.', 404);
    return { removed: true };
  }

  // ── helpers ───────────────────────────────────────────────────────────────

  async #assertCircleMember(circleId: string, m: AuthedMember) {
    const c = await this.#db.query('SELECT 1 FROM app.circles WHERE id = $1', [circleId]);
    if (!c.rowCount) throw new IdentityError('No such group.', 404);
    const cm = await this.#db.query('SELECT 1 FROM app.circle_members WHERE circle_id = $1 AND identity_uuid = $2', [circleId, m.identityUuid]);
    if (!cm.rowCount) throw new IdentityError('You are not a member of this group.', 403);
  }

  /** A group document needs circle membership; a personal document needs its owner. */
  async #assertMayAccess(m: AuthedMember, d: Record<string, unknown>) {
    if (d.circle_id) {
      await this.#assertCircleMember(d.circle_id as string, m);
    } else if (d.created_by !== m.identityUuid) {
      throw new IdentityError('This document is private.', 403);
    }
  }

  #fields(body: Record<string, unknown>) {
    return {
      title: text(body.title, 'title', 1, 200),
      description: body.description === undefined || body.description === null ? '' : text(body.description, 'description', 0, 4000),
      content: body.content === undefined || body.content === null ? '' : text(body.content, 'content', 0, 200_000),
      docType: body.docType === undefined ? 'note' as DocumentType : docType(body.docType),
      tags: tagList(body.tags),
    };
  }

  async #event(q: { query: Db['query'] }, documentId: string, actor: string, kind: string, note: string) {
    if (!KINDS.has(kind)) return;
    await q.query('INSERT INTO app.document_events (document_id, actor, kind, note) VALUES ($1, $2, $3, $4)', [documentId, actor, kind, note]);
  }
}

// ── pure helpers ─────────────────────────────────────────────────────────────

function text(v: unknown, field: string, min: number, max: number): string {
  const s = typeof v === 'string' ? v.trim() : '';
  if (s.length < min || s.length > max) throw new IdentityError(`${field} must be ${min}–${max} characters.`);
  return s;
}

function docType(v: unknown): DocumentType {
  const s = String(v ?? '').toLowerCase();
  if (!TYPES.has(s)) throw new IdentityError('docType must be note, meeting_notes, specification, report, guideline, reference, plan or other');
  return s as DocumentType;
}

function tagList(v: unknown): string[] {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) throw new IdentityError('tags must be an array.');
  return v.map((t) => text(t, 'tag', 1, 80));
}

function iso(v: unknown): string {
  return v instanceof Date ? v.toISOString() : String(v ?? '');
}

function summarize(d: Record<string, unknown>) {
  return {
    id: d.id, circleId: d.circle_id ?? null, title: d.title, description: d.description ?? '',
    docType: d.doc_type ?? 'note', tags: Array.isArray(d.tags) ? d.tags : [], version: Number(d.version ?? 1),
    createdBy: d.created_by, ...(d.drafted_by ? { draftedBy: d.drafted_by } : {}), updatedBy: d.updated_by ?? null, createdAt: iso(d.created_at), updatedAt: iso(d.updated_at),
  };
}

function detail(d: Record<string, unknown>) {
  return { ...summarize(d), content: d.content ?? '' };
}