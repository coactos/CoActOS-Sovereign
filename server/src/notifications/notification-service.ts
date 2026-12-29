/**
 * Notifications: a feed per person of things that need their attention or
 * that they will want to know (ported from CoActOS's notification feed for the
 * features CoActOS-Sovereign has). Services call `notify` when something
 * happens; people see the feed in the app, updated live, and devices that are
 * not connected get a native push that says only that something is waiting.
 *
 * Title, body and link are AES-256-GCM encrypted at rest (NotificationContentBox),
 * keyed from the instance's dedicated notification secret, so a leaked app DB
 * alone does not reveal what happened.
 */
import type { Db } from '../db/sqlite.js';
import { IdentityError } from '../identity/member-identity.js';
import type { AuthedMember } from '../identity/member-service.js';
import type { EventBus } from '../events/event-bus.js';
import { isPushHandle, type PushSender } from '../push/push.js';
import type { NotificationContentBox } from './content-box.js';

export type NotificationKind =
  | 'role.offered' | 'role.accepted' | 'role.declined' | 'role.interest'
  | 'role.request' | 'role.request_answered' | 'role.changed'
  | 'agreement.to_sign' | 'agreement.in_force'
  | 'decision.proposed' | 'decision.started' | 'decision.step' | 'decision.to_attest' | 'decision.completed'
  | 'vote.opened' | 'vote.closed'
  | 'tension.about_you'
  | 'group.added'
  | 'task.assigned' | 'task.comment'
  | 'org.applied' | 'org.accepted' | 'org.left' | 'org.admins' | 'org.updated' | 'org.backup'
  | 'agent.to_sponsor' | 'agent.changed'
  | 'purpose.changed'
  | 'payment.requested' | 'payment.answered' | 'payment.paid' | 'payment.failed' | 'payment.refunded' | 'payment.renewal' | 'payment.settings' | 'payment.link_changed'
  | 'decision.final_review' | 'decision.final_review_done'
  | 'work.finished' | 'recognition.asked' | 'recognition.received'
  | 'report.made' | 'report.answered'
  | 'relationship.requested' | 'relationship.accepted' | 'relationship.completed'
  | 'meeting.invited' | 'meeting.changed' | 'meeting.cancelled' | 'meeting.reminder' | 'meeting.rsvp' | 'meeting.minutes';

export interface NewNotification {
  kind: NotificationKind;
  title: string;
  body?: string;
  /** App path within the organization, e.g. `decision/<id>`. */
  link?: string;
  /** Who caused it (not notified themselves). */
  actor?: string | null;
  /** No sound on a closed phone: it can wait until the app is opened. */
  quiet?: boolean;
}

export class NotificationService {
  readonly #db: Db;
  readonly #bus: EventBus;
  readonly #push: PushSender;
  readonly #box: NotificationContentBox;
  readonly #domain: string;

  constructor(deps: { db: Db; bus: EventBus; push?: PushSender; box: NotificationContentBox; domain: string }) {
    this.#db = deps.db;
    this.#bus = deps.bus;
    this.#push = deps.push ?? { send: async () => {} };
    this.#box = deps.box;
    this.#domain = deps.domain;
  }

  /** Notify these people (never the actor). Failures never break the action that caused them. */
  async notify(identityUuids: Iterable<string>, n: NewNotification): Promise<void> {
    const asked = [...new Set(identityUuids)].filter((u) => u && u !== n.actor);
    if (!asked.length) return;
    // Someone who has left is told nothing more, wherever their name still stands.
    const gone = new Set((await this.#db.query("SELECT identity_uuid FROM app.members WHERE identity_uuid = ANY($1) AND kind = 'former'", [asked])).rows.map((r) => r.identity_uuid as string));
    // Nobody has to hear from someone they blocked who wants to connect.
    if (n.kind === 'relationship.requested') for (const r of (await this.#db.query('SELECT blocker FROM app.member_blocks WHERE blocked = $1', [n.actor])).rows) gone.add(r.blocker as string);
    const to = asked.filter((u) => !gone.has(u));
    if (!to.length) return;
    const title = n.title.slice(0, 300);
    const body = (n.body ?? '').slice(0, 1000);
    const link = n.link ?? null;
    try {
      for (const u of to) {
        await this.#db.query(
          'INSERT INTO app.notifications (identity_uuid, kind, title, body, link, actor) VALUES ($1, $2, $3, $4, $5, $6)',
          [u, n.kind, this.#box.seal(title), body ? this.#box.seal(body) : body, link ? this.#box.seal(link) : null, n.actor ?? null],
        );
      }
      // Decide who needs a push before waking connected devices (waking them ends their wait).
      const offline = n.quiet ? [] : await this.#offlineDevices(to);
      this.#bus.emit(to, { type: 'notification', kind: n.kind });
      await this.#pushTo(offline);
    } catch (err) {
      console.error('[notifications] could not notify:', (err as Error).message);
    }
  }

  async list(m: AuthedMember, opts: { before?: number; limit?: number; unread?: boolean } = {}) {
    const limit = Math.min(100, Math.max(1, opts.limit ?? 50));
    const rows = (await this.#db.query(
      `SELECT n.*, a.display_name AS actor_name FROM app.notifications n LEFT JOIN app.members a ON a.identity_uuid = n.actor
        WHERE n.identity_uuid = $1 AND ($2::bigint IS NULL OR n.id < $2) ${opts.unread ? 'AND n.read_at IS NULL' : ''} ORDER BY n.id DESC LIMIT $3`,
      [m.identityUuid, opts.before ?? null, limit + 1],
    )).rows;
    return {
      /** There are older ones. */
      more: rows.length > limit,
      notifications: rows.slice(0, limit).map((r) => ({
        id: Number(r.id), kind: r.kind as NotificationKind, title: this.#box.openOr(r.title as string), body: this.#box.openOr(r.body as string), link: r.link ? this.#box.openOr(r.link as string) : null,
        actor: r.actor_name as string | null, createdAt: r.created_at as Date, read: Boolean(r.read_at),
      })),
      unread: await this.unread(m.identityUuid),
    };
  }

  async unread(identityUuid: string): Promise<number> {
    return (await this.#db.query('SELECT count(*)::int AS n FROM app.notifications WHERE identity_uuid = $1 AND read_at IS NULL', [identityUuid])).rows[0].n;
  }

  async latestId(identityUuid: string): Promise<number> {
    return Number((await this.#db.query('SELECT max(id) AS id FROM app.notifications WHERE identity_uuid = $1', [identityUuid])).rows[0].id ?? 0);
  }

  /** Mark some (ids) or all as read. */
  async markRead(m: AuthedMember, body: { ids?: unknown; all?: unknown }) {
    if (body.all === true) {
      await this.#db.query('UPDATE app.notifications SET read_at = now() WHERE identity_uuid = $1 AND read_at IS NULL', [m.identityUuid]);
    } else {
      if (!Array.isArray(body.ids) || body.ids.some((x) => !Number.isInteger(x))) throw new IdentityError('ids must be a list of notification ids');
      await this.#db.query('UPDATE app.notifications SET read_at = now() WHERE identity_uuid = $1 AND id = ANY($2) AND read_at IS NULL', [m.identityUuid, body.ids]);
    }
    return { unread: await this.unread(m.identityUuid) };
  }

  /** Recipients' devices with push tokens that are not connected now. */
  async #offlineDevices(identityUuids: string[]): Promise<Array<{ id: string; push_token: string }>> {
    return (await this.#db.query(
      'SELECT id, push_token FROM app.chat_devices WHERE identity_uuid = ANY($1) AND push_token IS NOT NULL AND revoked_at IS NULL', [identityUuids],
    )).rows.filter((d) => isPushHandle(d.push_token) && !this.#bus.isOnline(d.id));
  }

  /** A generic push to devices that were not connected (never the content). */
  async #pushTo(devices: Array<{ id: string; push_token: string }>) {
    if (!devices.length) return;
    const org = (await this.#db.query('SELECT org_name FROM app.instance WHERE id = 1')).rows[0]?.org_name ?? 'CoActOS';
    // Nobody waits for it.
    void this.#push.send(devices.map((d) => ({
      to: d.push_token, kind: 'notification' as const, title: org,
      data: { instance: this.#domain },
    })));
  }
}
