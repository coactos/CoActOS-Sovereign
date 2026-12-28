/**
 * Keeping people safe: blocking someone, and reporting a message, a document or a person to the admins.
 *
 * Whoever a report is about does not see it, even as an admin. They are not told who reported them, or
 * that they were blocked. Notes and quotes are sealed at rest, as notifications are.
 */
import { randomBytes } from 'node:crypto';
import { REPORT_REASONS, type Report, type ReportOutcome, type ReportReason, type ReportSubject, type Safety } from '@coactos/client-core/safety';
import type { ChatService } from '../chat/chat-service.js';
import type { Db } from '../db/sqlite.js';
import { IdentityError } from '../identity/member-identity.js';
import type { AuthedMember } from '../identity/member-service.js';
import type { NotificationContentBox } from '../notifications/content-box.js';
import type { NotificationService } from '../notifications/notification-service.js';

interface Deps {
  db: Db;
  box: NotificationContentBox;
  chat: ChatService;
  notifications: NotificationService;
  /** Fails when this member may not read the document. */
  readable: (m: AuthedMember, documentId: string) => Promise<unknown>;
}

const text = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

export class SafetyService {
  readonly #d: Deps;
  constructor(deps: Deps) { this.#d = deps; }

  async view(m: AuthedMember): Promise<Safety> {
    const blocked = (await this.#d.db.query(
      'SELECT m.did, m.display_name FROM app.member_blocks b JOIN app.members m ON m.identity_uuid = b.blocked WHERE b.blocker = $1 ORDER BY lower(m.display_name)', [m.identityUuid],
    )).rows.map((r) => ({ did: r.did as string, displayName: r.display_name as string }));
    return { blocked, reports: m.isOrgAdmin ? await this.#reports(m) : null };
  }

  async setBlocked(m: AuthedMember, did: string, on: boolean): Promise<Safety> {
    const { db } = this.#d;
    const who = (await db.query('SELECT identity_uuid FROM app.members WHERE did = $1', [did])).rows[0]?.identity_uuid as string | undefined;
    if (!who) throw new IdentityError('No such member.', 404);
    if (who === m.identityUuid) throw new IdentityError('You cannot block yourself.');
    if (on) await db.query('INSERT INTO app.member_blocks (blocker, blocked) VALUES ($1, $2) ON CONFLICT DO NOTHING', [m.identityUuid, who]);
    else await db.query('DELETE FROM app.member_blocks WHERE blocker = $1 AND blocked = $2', [m.identityUuid, who]);
    return this.view(m);
  }

  /** `seenBy`: how many admins can see it. None, when the only admin is the one it is about. */
  async report(m: AuthedMember, body: Record<string, unknown>): Promise<{ seenBy: number }> {
    const { db, box, chat, notifications } = this.#d;
    const subject = body.subject as ReportSubject;
    if (typeof body.reason !== 'string' || !Object.hasOwn(REPORT_REASONS, body.reason)) throw new IdentityError('Say what is wrong with it.');
    let about: string | undefined;
    let seq: number | null = null;
    let documentId: string | null = null;
    if (subject === 'message') {
      seq = Number(body.seq);
      about = await chat.senderOf(m, String(body.conversationId ?? ''), seq);
    } else if (subject === 'document') {
      documentId = String(body.documentId ?? '');
      await this.#d.readable(m, documentId);
      about = (await db.query('SELECT coalesce(updated_by, created_by) AS u FROM app.documents WHERE id = $1', [documentId])).rows[0]?.u;
    } else if (subject === 'person') {
      about = (await db.query('SELECT identity_uuid FROM app.members WHERE did = $1', [body.did])).rows[0]?.identity_uuid;
    } else throw new IdentityError('subject must be message, document or person');
    if (!about) throw new IdentityError('That is not here any more.', 404);
    if (about === m.identityUuid) throw new IdentityError('This is your own.');
    await db.query(
      'INSERT INTO app.reports (id, reporter, about, subject, message_seq, document_id, reason, note, quote) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)',
      [randomBytes(9).toString('base64url'), m.identityUuid, about, subject, seq, documentId, body.reason,
        box.seal(text(body.note, 2000)), box.seal(subject === 'message' ? text(body.quote, 4000) : '')],
    );
    const admins = (await db.query('SELECT identity_uuid FROM app.members WHERE is_org_admin AND identity_uuid <> $1', [about])).rows.map((r) => r.identity_uuid as string);
    await notifications.notify(admins, { kind: 'report.made', title: `Someone reported a ${subject}`, body: REPORT_REASONS[body.reason as ReportReason], link: 'safety', actor: m.identityUuid });
    return { seenBy: admins.length };
  }

  async close(m: AuthedMember, id: string, body: Record<string, unknown>): Promise<Safety> {
    if (!m.isOrgAdmin) throw new IdentityError('Only organization admins deal with reports.', 403);
    const { db, box, chat, notifications } = this.#d;
    const r = (await db.query('SELECT * FROM app.reports WHERE id = $1 AND about <> $2', [id, m.identityUuid])).rows[0];
    if (!r) throw new IdentityError('No such report.', 404);
    if (r.closed_at) throw new IdentityError('Someone has already dealt with this report.', 409);
    const outcome = body.outcome as ReportOutcome;
    if (!['removed', 'handled', 'nothing'].includes(outcome)) throw new IdentityError('outcome must be removed, handled or nothing');
    if (outcome === 'removed') {
      if (r.subject !== 'message') throw new IdentityError('Only a message can be removed from here.');
      await chat.removeMessage(Number(r.message_seq));
    }
    const answer = text(body.answer, 1000);
    const closed = await db.query('UPDATE app.reports SET outcome = $2, answer = $3, closed_by = $4, closed_at = now() WHERE id = $1 AND closed_at IS NULL', [id, outcome, box.seal(answer), m.identityUuid]);
    if (closed.rowCount) {
      const what = { removed: 'The message was removed.', handled: 'An admin dealt with it.', nothing: 'An admin looked at it and changed nothing.' }[outcome];
      await notifications.notify([r.reporter], { kind: 'report.answered', title: 'Your report was looked at', body: answer ? `${what} ${answer}` : what, link: 'safety', actor: m.identityUuid });
    }
    return this.view(m);
  }

  async #reports(m: AuthedMember): Promise<Report[]> {
    const { db, box } = this.#d;
    const rows = (await db.query(
      `SELECT r.*, p.did AS p_did, p.display_name AS p_name, a.did AS a_did, a.display_name AS a_name, a.kind AS a_kind,
              c.display_name AS c_name, d.id AS d_id, d.title AS d_title, d.circle_id AS d_circle
         FROM app.reports r JOIN app.members p ON p.identity_uuid = r.reporter JOIN app.members a ON a.identity_uuid = r.about
         LEFT JOIN app.members c ON c.identity_uuid = r.closed_by LEFT JOIN app.documents d ON d.id = r.document_id
        WHERE r.about <> $1 ORDER BY r.closed_at IS NOT NULL, r.created_at DESC LIMIT 100`, [m.identityUuid],
    )).rows;
    return rows.map((r) => ({
      id: r.id, subject: r.subject, reason: r.reason, note: box.openOr(r.note), quote: box.openOr(r.quote), createdAt: r.created_at,
      reporter: { did: r.p_did, displayName: r.p_name }, about: { did: r.a_did, displayName: r.a_name, here: r.a_kind !== 'former' },
      document: r.d_id ? { id: r.d_id, title: r.d_title, circleId: r.d_circle } : null,
      closed: r.closed_at ? { at: r.closed_at, by: r.c_name ?? '', outcome: r.outcome, answer: box.openOr(r.answer) } : null,
    })) as Report[];
  }

  /** Someone who deleted their identity: what they wrote in reports goes, and whom they blocked. */
  async erase(identityUuid: string) {
    const { db } = this.#d;
    await db.query('DELETE FROM app.member_blocks WHERE blocker = $1', [identityUuid]);
    await db.query("UPDATE app.reports SET note = '' WHERE reporter = $1", [identityUuid]);
    await db.query("UPDATE app.reports SET quote = '' WHERE about = $1 AND closed_at IS NOT NULL", [identityUuid]);
  }
}
