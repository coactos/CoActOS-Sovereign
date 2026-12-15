/**
 * Notifications: a feed per person of things that need their attention or
 * that they will want to know (ported from CoActOS's notification feed for the
 * features CoActOS-Sovereign has). Services call `notify` when something
 * happens; people see the feed in the app, updated live, and devices that are
 * not connected get a push that says only that something is waiting.
 */
import type { Db } from '../db/sqlite.js';
import { IdentityError } from '../identity/member-identity.js';
import type { AuthedMember } from '../identity/member-service.js';
import type { EventBus } from '../events/event-bus.js';
import type { PushSender } from '../chat/chat-service.js';

export type NotificationKind =
  | 'role.offered' | 'role.accepted' | 'role.declined' | 'role.interest'
  | 'agreement.to_sign' | 'agreement.in_force'
  | 'decision.started' | 'decision.step' | 'decision.to_attest' | 'decision.completed'
  | 'vote.opened' | 'vote.closed'
  | 'tension.about_you'
  | 'group.added'
  | 'org.applied'
  | 'purpose.changed'
  | 'decision.final_review' | 'decision.final_review_done'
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
}

export class NotificationService {
  readonly #db: Db;
  readonly #bus: EventBus;
  readonly #push: PushSender;

  constructor(deps: { db: Db; bus: EventBus; push?: PushSender }) {
    this.#db = deps.db;
    this.#bus = deps.bus;
    this.#push = deps.push ?? { send: async () => {} };
  }

  /** Notify these people (never the actor). Failures never break the action that caused them. */
  async notify(identityUuids: Iterable<string>, n: NewNotification): Promise<void> {
    const to = [...new Set(identityUuids)].filter((u) => u && u !== n.actor);
    if (!to.length) return;
    try {
      for (const u of to) {
        await this.#db.query(
          'INSERT INTO app.notifications (identity_uuid, kind, title, body, link, actor) VALUES ($1, $2, $3, $4, $5, $6)',
          [u, n.kind, n.title.slice(0, 300), (n.body ?? '').slice(0, 1000), n.link ?? null, n.actor ?? null],
        );
      }
      // Decide who needs a push before waking connected devices (waking them ends their wait).
      const offline = await this.#offlineDevices(to);
      this.#bus.emit(to, { type: 'notification', kind: n.kind });
      await this.#pushTo(offline);
    } catch (err) {
      console.error('[notifications] could not notify:', (err as Error).message);
    }
  }

  async list(m: AuthedMember, opts: { before?: number; limit?: number } = {}) {
    const limit = Math.min(100, Math.max(1, opts.limit ?? 50));
    const rows = (await this.#db.query(
      `SELECT n.*, a.display_name AS actor_name FROM app.notifications n LEFT JOIN app.members a ON a.identity_uuid = n.actor
        WHERE n.identity_uuid = $1 AND ($2::bigint IS NULL OR n.id < $2) ORDER BY n.id DESC LIMIT $3`,
      [m.identityUuid, opts.before ?? null, limit],
    )).rows;
    return {
      notifications: rows.map((r) => ({
        id: Number(r.id), kind: r.kind as NotificationKind, title: r.title as string, body: r.body as string, link: r.link as string | null,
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
    )).rows.filter((d) => !this.#bus.isOnline(d.id));
  }

  /** A generic push (no details). */
  async #pushTo(devices: Array<{ id: string; push_token: string }>) {
    if (!devices.length) return;
    const org = (await this.#db.query('SELECT org_name FROM app.instance WHERE id = 1')).rows[0]?.org_name ?? 'CoActOS';
    await this.#push.send(devices.map((d) => ({ to: d.push_token, title: org, body: 'You have something new to look at', data: { kind: 'notification' } })));
  }
}
