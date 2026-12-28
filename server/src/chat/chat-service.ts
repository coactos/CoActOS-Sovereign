/**
 * End-to-end encrypted chat (plan §7): the instance relays and stores
 * ciphertext only. It knows who is in which conversation and which devices
 * they have, keeps sender-key deliveries (sealed per device), stores encrypted
 * messages, wakes waiting devices, and sends content-free push notifications.
 *
 * Conversations: one per group (members follow the group), direct messages,
 * and ad-hoc groups. Every change of members or of their devices starts a new
 * epoch; messages are only visible to members for the epochs they belonged in.
 * Delivery is by long-polling (no extra infrastructure; one process per
 * instance, plan §7.3 revised): the app DB is the history and the offline queue.
 */
import { randomBytes } from 'node:crypto';
import { encodeRotationLogEntry } from '@coactos/vta-core';
import type { Db, DbClient } from '../db/sqlite.js';
import type { TrustDb } from '../trust/trust-db.js';
import { IdentityError, storedLog } from '../identity/member-identity.js';
import { isPerson } from '../agents/agent-standing.js';
import type { AuthedMember } from '../identity/member-service.js';
import type { EventBus } from '../events/event-bus.js';
import { isPushHandle, type PushSender } from '../push/push.js';

const MAX_PAYLOAD = 64 * 1024;

type Q = { query: Db['query'] } | DbClient;

export class ChatService {
  readonly #db: Db;
  readonly #trust: TrustDb;
  readonly #push: PushSender;
  readonly #bus: EventBus;
  readonly #domain: string;

  constructor(deps: { db: Db; trust: TrustDb; bus: EventBus; push?: PushSender; domain: string }) {
    this.#db = deps.db;
    this.#trust = deps.trust;
    this.#push = deps.push ?? { send: async () => {} };
    this.#bus = deps.bus;
    this.#domain = deps.domain;
  }

  // ── devices and directory ───────────────────────────────────────────────

  /** This session's chat device: the phone (its context keys) or a linked browser with a chat key. */
  async me(m: AuthedMember) {
    return { deviceId: await this.#deviceOf(m) };
  }

  async registerPush(m: AuthedMember, body: { token?: unknown }) {
    const deviceId = await this.#deviceOf(m);
    const token = isPushHandle(body.token) ? body.token : null;
    await this.#db.query('UPDATE app.chat_devices SET push_token = $2 WHERE id = $1', [deviceId, token]);
    return { deviceId, push: Boolean(token) };
  }

  /** Public keys and proofs for members' devices; clients verify them before trusting any. */
  async directory(dids: string[]) {
    if (dids.length > 200) throw new IdentityError('Too many members at once.');
    const members = (await this.#db.query(
      `SELECT m.identity_uuid, m.did, c.agreement_public_key, c.delegation
         FROM app.members m JOIN app.member_contexts c USING (identity_uuid)
        WHERE m.did = ANY($1) AND c.revoked_at IS NULL`, [dids],
    )).rows;
    const out = [];
    for (const x of members) {
      const log = await storedLog(this.#trust.ds, x.did);
      const browsers = (await this.#db.query(
        `SELECT id, public_key, chat_agreement_key, delegation FROM app.linked_devices
          WHERE identity_uuid = $1 AND revoked_at IS NULL AND expires_at > now() AND chat_agreement_key IS NOT NULL`, [x.identity_uuid],
      )).rows;
      out.push({
        did: x.did,
        rotationLog: log.map((e) => Buffer.from(encodeRotationLogEntry(e)).toString('base64')),
        delegation: x.delegation,
        devices: [
          { id: phoneId(x.identity_uuid), kind: 'phone', agreementKey: b64(x.agreement_public_key) },
          ...browsers.map((b) => ({
            id: b.id, kind: 'browser', agreementKey: b64(b.chat_agreement_key), authKey: b64(b.public_key), delegation: b.delegation,
          })),
        ],
      });
    }
    return { members: out };
  }

  // ── conversations ───────────────────────────────────────────────────────

  async list(m: AuthedMember) {
    const deviceId = await this.#deviceOf(m);
    const circles = (await this.#db.query(
      `SELECT c.id FROM app.circles c JOIN app.circle_members cm ON cm.circle_id = c.id WHERE cm.identity_uuid = $1 AND c.archived_at IS NULL`, [m.identityUuid],
    )).rows;
    for (const c of circles) await this.syncGroup(c.id);
    const rows = (await this.#db.query(
      `SELECT v.*, c.name AS circle_name, mem.joined_epoch,
              (SELECT group_concat(x.display_name, ', ' ORDER BY x.display_name) FROM (
                 SELECT om.conversation_id, o.display_name FROM app.conversation_members om JOIN app.members o USING (identity_uuid)
                  WHERE (om.left_epoch IS NULL OR EXISTS (SELECT 1 FROM app.conversations d WHERE d.id = om.conversation_id AND d.kind = 'direct')) AND om.identity_uuid <> $1) x
                WHERE x.conversation_id = v.id) AS others,
              (SELECT count(*)::int FROM app.chat_messages msg WHERE msg.conversation_id = v.id AND msg.epoch >= mem.joined_epoch
                  AND msg.seq > coalesce((SELECT read_seq FROM app.chat_cursors cu WHERE cu.device_id = $2 AND cu.conversation_id = v.id), 0)
                  AND msg.identity_uuid <> $1 AND NOT EXISTS (SELECT 1 FROM app.member_blocks b WHERE b.blocker = $1 AND b.blocked = msg.identity_uuid)) AS unread,
              (SELECT max(seq) FROM app.chat_messages msg WHERE msg.conversation_id = v.id AND msg.epoch >= mem.joined_epoch) AS last_seq
         FROM app.conversations v JOIN app.conversation_members mem ON mem.conversation_id = v.id AND mem.identity_uuid = $1 AND mem.left_epoch IS NULL
         LEFT JOIN app.circles c ON c.id = v.circle_id
        ORDER BY v.last_message_at DESC NULLS LAST, v.created_at DESC`, [m.identityUuid, deviceId],
    )).rows;
    return {
      conversations: rows.map((r) => ({
        id: r.id as string, kind: r.kind as 'group' | 'direct' | 'adhoc', circleId: r.circle_id as string | null,
        title: (r.kind === 'group' ? r.circle_name : r.kind === 'direct' ? r.others : r.title || r.others) ?? '',
        epoch: r.epoch as number, unread: r.unread as number, lastSeq: Number(r.last_seq ?? 0), lastMessageAt: r.last_message_at,
      })),
    };
  }

  /** Start a direct conversation (or reuse the existing one) or an ad-hoc group. */
  async create(m: AuthedMember, body: { kind?: unknown; did?: unknown; dids?: unknown; title?: unknown }) {
    if (body.kind === 'direct') {
      const [other] = await this.#uuids([body.did]);
      if (other === m.identityUuid) throw new IdentityError('Pick someone other than yourself.');
      const existing = (await this.#db.query(
        `SELECT v.id FROM app.conversations v
          WHERE v.kind = 'direct'
            AND EXISTS (SELECT 1 FROM app.conversation_members a WHERE a.conversation_id = v.id AND a.identity_uuid = $1 AND a.left_epoch IS NULL)
            AND EXISTS (SELECT 1 FROM app.conversation_members b WHERE b.conversation_id = v.id AND b.identity_uuid = $2 AND b.left_epoch IS NULL)`,
        [m.identityUuid, other],
      )).rows[0];
      if (existing) return { id: existing.id as string };
      await this.#notBlocked(m.identityUuid, other);
      return { id: await this.#createConversation('direct', null, '', m.identityUuid, [m.identityUuid, other]) };
    }
    if (body.kind === 'adhoc') {
      const others = await this.#uuids(Array.isArray(body.dids) ? body.dids : []);
      const title = typeof body.title === 'string' ? body.title.trim().slice(0, 120) : '';
      return { id: await this.#createConversation('adhoc', null, title, m.identityUuid, [...new Set([m.identityUuid, ...others])]) };
    }
    throw new IdentityError('kind must be direct or adhoc');
  }

  /** Ad-hoc conversations: add people, or leave. Group conversations follow the group. */
  async changeMembers(m: AuthedMember, id: string, body: { add?: unknown; leave?: unknown }) {
    const c = await this.#member(m, id);
    if (c.kind !== 'adhoc') throw new IdentityError('Members of this conversation follow its group.', 409);
    if (body.leave === true) {
      await this.#tx(async (q) => this.#setMembers(q, id, { remove: [m.identityUuid] }));
      return { left: true };
    }
    const add = await this.#uuids(Array.isArray(body.add) ? body.add : []);
    await this.#tx(async (q) => this.#setMembers(q, id, { add }));
    return this.detail(m, id);
  }

  /** Bring a group's conversation in line with the group's members. */
  async syncGroup(circleId: string) {
    const circle = (await this.#db.query('SELECT id, name, archived_at FROM app.circles WHERE id = $1', [circleId])).rows[0];
    if (!circle) return;
    let conv = (await this.#db.query('SELECT id FROM app.conversations WHERE circle_id = $1', [circleId])).rows[0];
    const members = (await this.#db.query(`SELECT cm.identity_uuid FROM app.circle_members cm WHERE cm.circle_id = $1 AND ${isPerson('cm.identity_uuid')}`, [circleId])).rows.map((r) => r.identity_uuid as string);
    if (!conv) {
      if (circle.archived_at || !members.length) return;
      try {
        await this.#createConversation('group', circleId, '', null, members);
      } catch (err) {
        if ((err as { code?: string }).code !== '23505') throw err; // created concurrently
      }
      return;
    }
    const current = (await this.#db.query('SELECT identity_uuid FROM app.conversation_members WHERE conversation_id = $1 AND left_epoch IS NULL', [conv.id]))
      .rows.map((r) => r.identity_uuid as string);
    const add = members.filter((u) => !current.includes(u));
    const remove = current.filter((u) => !members.includes(u));
    if (add.length || remove.length) await this.#tx(async (q) => this.#setMembers(q, conv.id, { add, remove }));
  }

  /** Someone left the organization: they leave every conversation, new keys are made without them, and nothing is pushed to them. */
  async memberLeft(identityUuid: string) {
    await this.#db.query('UPDATE app.chat_devices SET push_token = NULL WHERE identity_uuid = $1', [identityUuid]);
    const convs = (await this.#db.query('SELECT conversation_id FROM app.conversation_members WHERE identity_uuid = $1 AND left_epoch IS NULL', [identityUuid])).rows;
    for (const c of convs) await this.#tx(async (q) => this.#setMembers(q, c.conversation_id, { remove: [identityUuid] }));
  }

  /** A member's devices changed (a browser linked or unlinked): new epochs everywhere they are. */
  async devicesChanged(identityUuid: string) {
    const convs = (await this.#db.query('SELECT conversation_id FROM app.conversation_members WHERE identity_uuid = $1 AND left_epoch IS NULL', [identityUuid])).rows;
    for (const c of convs) await this.#tx(async (q) => { await this.#bumpEpoch(q, c.conversation_id); });
  }

  async detail(m: AuthedMember, id: string) {
    const c = await this.#member(m, id);
    const deviceId = await this.#deviceOf(m);
    const members = (await this.#db.query(
      `SELECT m.identity_uuid, m.did, m.display_name FROM app.conversation_members cm JOIN app.members m USING (identity_uuid)
        WHERE cm.conversation_id = $1 AND cm.left_epoch IS NULL ORDER BY lower(m.display_name)`, [id],
    )).rows;
    const recipients = await this.#activeDevices(members.map((x) => x.identity_uuid));
    const mine = (await this.#db.query(
      'SELECT id FROM app.chat_sender_keys WHERE conversation_id = $1 AND epoch = $2 AND device_id = $3 ORDER BY created_at DESC LIMIT 1', [id, c.epoch, deviceId],
    )).rows[0];
    const circle = c.circle_id ? (await this.#db.query('SELECT name FROM app.circles WHERE id = $1', [c.circle_id])).rows[0] : null;
    return {
      id: c.id as string, kind: c.kind as 'group' | 'direct' | 'adhoc', circleId: c.circle_id as string | null,
      title: (circle?.name ?? c.title) as string, epoch: c.epoch as number,
      members: members.map((x) => ({ did: x.did as string, displayName: x.display_name as string })),
      recipients: recipients.map((r) => ({ deviceId: r.deviceId, did: r.did })),
      mySenderKeyId: (mine?.id ?? null) as string | null,
    };
  }

  // ── keys and messages ───────────────────────────────────────────────────

  async publishSenderKey(m: AuthedMember, id: string, body: { epoch?: unknown; senderKeyId?: unknown; envelopes?: unknown }) {
    const c = await this.#member(m, id);
    const deviceId = await this.#deviceOf(m);
    if (body.epoch !== c.epoch) throw new IdentityError('The conversation has changed; make a new key.', 409);
    if (typeof body.senderKeyId !== 'string' || !/^[A-Za-z0-9_-]{8,40}$/.test(body.senderKeyId)) throw new IdentityError('senderKeyId is invalid');
    if (!Array.isArray(body.envelopes) || !body.envelopes.length) throw new IdentityError('envelopes are required');
    const members = (await this.#db.query('SELECT identity_uuid FROM app.conversation_members WHERE conversation_id = $1 AND left_epoch IS NULL', [id]))
      .rows.map((r) => r.identity_uuid as string);
    const allowed = new Set((await this.#activeDevices(members)).map((d) => d.deviceId));
    const envs = body.envelopes as Array<{ recipientDeviceId?: unknown; envelope?: unknown }>;
    for (const e of envs) {
      if (typeof e.recipientDeviceId !== 'string' || !allowed.has(e.recipientDeviceId)) throw new IdentityError('A key was addressed to a device outside the conversation; refresh and try again.', 409);
      if (typeof e.envelope !== 'string' || e.envelope.length > 4096) throw new IdentityError('envelope is invalid');
    }
    await this.#tx(async (q) => {
      await q.query('INSERT INTO app.chat_sender_keys (id, conversation_id, epoch, identity_uuid, device_id) VALUES ($1, $2, $3, $4, $5)',
        [body.senderKeyId, id, c.epoch, m.identityUuid, deviceId]);
      for (const e of envs) {
        await q.query('INSERT INTO app.chat_key_envelopes (sender_key_id, recipient_device_id, envelope) VALUES ($1, $2, $3)', [body.senderKeyId, e.recipientDeviceId, e.envelope]);
      }
    });
    this.#notify(members, { type: 'keys', conversationId: id });
    return { senderKeyId: body.senderKeyId as string };
  }

  /** Sender keys delivered to this device after `cursor`. */
  async keyEnvelopes(m: AuthedMember, cursor: number) {
    const deviceId = await this.#deviceOf(m);
    const rows = (await this.#db.query(
      `SELECT e.id, e.sender_key_id, e.envelope, k.conversation_id, k.epoch, k.device_id, mm.did
         FROM app.chat_key_envelopes e JOIN app.chat_sender_keys k ON k.id = e.sender_key_id JOIN app.members mm ON mm.identity_uuid = k.identity_uuid
        WHERE e.recipient_device_id = $1 AND e.id > $2 ORDER BY e.id LIMIT 500`, [deviceId, cursor],
    )).rows;
    return {
      envelopes: rows.map((r) => ({
        senderKeyId: r.sender_key_id as string, conversationId: r.conversation_id as string, epoch: r.epoch as number,
        senderDid: r.did as string, senderDeviceId: r.device_id as string, envelope: r.envelope as string,
      })),
      cursor: rows.length ? Number(rows[rows.length - 1].id) : cursor,
    };
  }

  async send(m: AuthedMember, id: string, body: { epoch?: unknown; senderKeyId?: unknown; encoding?: unknown; payload?: unknown }) {
    const c = await this.#member(m, id);
    const deviceId = await this.#deviceOf(m);
    if (body.epoch !== c.epoch) throw new IdentityError('The conversation has changed; make a new key.', 409);
    const key = (await this.#db.query('SELECT 1 FROM app.chat_sender_keys WHERE id = $1 AND conversation_id = $2 AND epoch = $3 AND device_id = $4',
      [body.senderKeyId, id, c.epoch, deviceId])).rows[0];
    if (!key) throw new IdentityError('Unknown sender key for this device and epoch.', 409);
    if (body.encoding !== 'sk1') throw new IdentityError('Unsupported encoding.');
    if (c.kind === 'direct') {
      for (const o of (await this.#db.query('SELECT identity_uuid FROM app.conversation_members WHERE conversation_id = $1 AND identity_uuid <> $2', [id, m.identityUuid])).rows) await this.#notBlocked(m.identityUuid, o.identity_uuid);
    }
    if (typeof body.payload !== 'string' || !body.payload || body.payload.length > MAX_PAYLOAD) throw new IdentityError('payload is invalid or too large');
    const seq = Number((await this.#db.query(
      `INSERT INTO app.chat_messages (conversation_id, epoch, sender_key_id, identity_uuid, device_id, encoding, payload)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING seq`, [id, c.epoch, body.senderKeyId, m.identityUuid, deviceId, body.encoding, body.payload],
    )).rows[0].seq);
    await this.#db.query('UPDATE app.conversations SET last_message_at = now() WHERE id = $1', [id]);
    await this.#db.query(
      `INSERT INTO app.chat_cursors (device_id, conversation_id, read_seq) VALUES ($1, $2, $3)
       ON CONFLICT (device_id, conversation_id) DO UPDATE SET read_seq = GREATEST(app.chat_cursors.read_seq, EXCLUDED.read_seq)`, [deviceId, id, seq],
    );
    const members = (await this.#db.query('SELECT identity_uuid FROM app.conversation_members WHERE conversation_id = $1 AND left_epoch IS NULL', [id]))
      .rows.map((r) => r.identity_uuid as string);
    // Decide who needs a push before waking connected devices (waking them ends their wait).
    const deaf = new Set((await this.#db.query('SELECT blocker FROM app.member_blocks WHERE blocked = $1', [m.identityUuid])).rows.map((r) => r.blocker as string));
    const offline = await this.#offlineDevices(members.filter((u) => u !== m.identityUuid && !deaf.has(u)));
    this.#notify(members, { type: 'message', conversationId: id, seq });
    await this.#pushNewMessage(offline, id);
    return { seq };
  }

  /** Messages of the epochs this member belonged to (their ciphertext; decrypted on devices). */
  async messages(m: AuthedMember, id: string, after: number) {
    const periods = (await this.#db.query(
      'SELECT joined_epoch, left_epoch FROM app.conversation_members WHERE conversation_id = $1 AND identity_uuid = $2', [id, m.identityUuid],
    )).rows;
    if (!periods.length) throw new IdentityError('You are not in this conversation.', 403);
    const rows = (await this.#db.query(
      `SELECT msg.seq, msg.epoch, msg.sender_key_id, msg.encoding, msg.payload, msg.removed_at, msg.created_at, mm.did, mm.display_name
         FROM app.chat_messages msg JOIN app.members mm ON mm.identity_uuid = msg.identity_uuid
        WHERE msg.conversation_id = $1 AND msg.seq > $2
          AND EXISTS (SELECT 1 FROM app.conversation_members p WHERE p.conversation_id = msg.conversation_id AND p.identity_uuid = $3
                        AND msg.epoch >= p.joined_epoch AND (p.left_epoch IS NULL OR msg.epoch < p.left_epoch))
        ORDER BY msg.seq LIMIT 200`, [id, after, m.identityUuid],
    )).rows;
    return {
      messages: rows.map((r) => ({
        seq: Number(r.seq), epoch: r.epoch as number, senderKeyId: r.sender_key_id as string, encoding: r.encoding as string,
        payload: r.payload as string, removed: Boolean(r.removed_at), createdAt: r.created_at as Date, senderDid: r.did as string, senderName: r.display_name as string,
      })),
    };
  }

  /** Who sent a message that this member can see. */
  async senderOf(m: AuthedMember, id: string, seq: number): Promise<string> {
    if (!Number.isInteger(seq)) throw new IdentityError('seq is invalid');
    const r = (await this.#db.query(
      `SELECT msg.identity_uuid FROM app.chat_messages msg JOIN app.conversation_members p ON p.conversation_id = msg.conversation_id AND p.identity_uuid = $3
        WHERE msg.conversation_id = $1 AND msg.seq = $2 AND msg.removed_at IS NULL AND msg.epoch >= p.joined_epoch AND (p.left_epoch IS NULL OR msg.epoch < p.left_epoch)`,
      [id, seq, m.identityUuid],
    )).rows[0];
    if (!r) throw new IdentityError('No such message.', 404);
    return r.identity_uuid as string;
  }

  /** Its text goes for good; that there was a message stays. Open chats show it when they are opened again. */
  async removeMessage(seq: number) {
    await this.#db.query("UPDATE app.chat_messages SET payload = '', removed_at = now() WHERE seq = $1 AND removed_at IS NULL", [seq]);
  }

  /** Someone deleted their identity: everything they wrote goes. */
  async erase(identityUuid: string) {
    await this.#db.query("UPDATE app.chat_messages SET payload = '', removed_at = now() WHERE identity_uuid = $1 AND removed_at IS NULL", [identityUuid]);
  }

  /** The one who is blocked is not told so. */
  async #notBlocked(me: string, other: string) {
    const rows = (await this.#db.query('SELECT blocker FROM app.member_blocks WHERE (blocker = $1 AND blocked = $2) OR (blocker = $2 AND blocked = $1)', [me, other])).rows;
    if (rows.some((r) => r.blocker === me)) throw new IdentityError('You blocked this person. Unblock them to write to them.', 403);
    if (rows.length) throw new IdentityError('You can’t write to this person.', 403);
  }

  async markRead(m: AuthedMember, id: string, body: { seq?: unknown }) {
    await this.#member(m, id);
    const deviceId = await this.#deviceOf(m);
    const seq = Number(body.seq);
    if (!Number.isInteger(seq) || seq < 0) throw new IdentityError('seq is invalid');
    const before = Number((await this.#db.query('SELECT read_seq FROM app.chat_cursors WHERE device_id = $1 AND conversation_id = $2', [deviceId, id])).rows[0]?.read_seq ?? 0);
    await this.#db.query(
      `INSERT INTO app.chat_cursors (device_id, conversation_id, read_seq) VALUES ($1, $2, $3)
       ON CONFLICT (device_id, conversation_id) DO UPDATE SET read_seq = GREATEST(app.chat_cursors.read_seq, EXCLUDED.read_seq)`, [deviceId, id, seq],
    );
    // So the count of unread messages goes down wherever this device shows it.
    if (seq > before) this.#notify([m.identityUuid], { type: 'read', conversationId: id });
    return { read: seq };
  }

  /** The newest message this member can see (for live updates; see LiveService). */
  async latestSeq(identityUuid: string): Promise<number> {
    return Number((await this.#db.query(
      `SELECT max(msg.seq) AS s FROM app.chat_messages msg JOIN app.conversation_members cm
         ON cm.conversation_id = msg.conversation_id AND cm.identity_uuid = $1 AND cm.left_epoch IS NULL AND msg.epoch >= cm.joined_epoch`, [identityUuid],
    )).rows[0].s ?? 0);
  }

  /** Messages from others that this device has not shown yet, in every conversation. */
  async unread(m: AuthedMember): Promise<number> {
    return (await this.#db.query(
      `SELECT count(*)::int AS n FROM app.chat_messages msg JOIN app.conversation_members cm
         ON cm.conversation_id = msg.conversation_id AND cm.identity_uuid = $1 AND cm.left_epoch IS NULL AND msg.epoch >= cm.joined_epoch
        WHERE msg.identity_uuid <> $1 AND NOT EXISTS (SELECT 1 FROM app.member_blocks b WHERE b.blocker = $1 AND b.blocked = msg.identity_uuid)
          AND msg.seq > coalesce((SELECT read_seq FROM app.chat_cursors cu WHERE cu.device_id = $2 AND cu.conversation_id = msg.conversation_id), 0)`,
      [m.identityUuid, m.deviceId ?? phoneId(m.identityUuid)],
    )).rows[0].n;
  }

  // ── helpers ─────────────────────────────────────────────────────────────

  async #createConversation(kind: string, circleId: string | null, title: string, createdBy: string | null, members: string[]) {
    const id = randomBytes(9).toString('base64url');
    await this.#tx(async (q) => {
      await q.query('INSERT INTO app.conversations (id, kind, circle_id, title, created_by) VALUES ($1, $2, $3, $4, $5)', [id, kind, circleId, title, createdBy]);
      for (const u of members) await q.query('INSERT INTO app.conversation_members (conversation_id, identity_uuid, joined_epoch) VALUES ($1, $2, 1)', [id, u]);
    });
    this.#notify(members, { type: 'conversation', conversationId: id });
    return id;
  }

  /** Add/remove members: a new epoch; leavers see epochs before it, joiners from it. */
  async #setMembers(q: Q, id: string, change: { add?: string[]; remove?: string[] }) {
    const epoch = await this.#bumpEpoch(q, id);
    for (const u of change.remove ?? []) {
      await q.query('UPDATE app.conversation_members SET left_epoch = $3, left_at = now() WHERE conversation_id = $1 AND identity_uuid = $2 AND left_epoch IS NULL', [id, u, epoch]);
    }
    for (const u of change.add ?? []) {
      await q.query(
        `INSERT INTO app.conversation_members (conversation_id, identity_uuid, joined_epoch) VALUES ($1, $2, $3)
         ON CONFLICT (conversation_id, identity_uuid) WHERE left_epoch IS NULL DO NOTHING`, [id, u, epoch]);
    }
  }

  async #bumpEpoch(q: Q, id: string): Promise<number> {
    const epoch = (await q.query('UPDATE app.conversations SET epoch = epoch + 1 WHERE id = $1 RETURNING epoch', [id])).rows[0].epoch as number;
    const members = (await q.query('SELECT identity_uuid FROM app.conversation_members WHERE conversation_id = $1 AND left_epoch IS NULL', [id])).rows;
    setImmediate(() => this.#notify(members.map((r) => r.identity_uuid), { type: 'epoch', conversationId: id, epoch }));
    return epoch;
  }

  /** Active chat devices of these members (rows created on demand). */
  async #activeDevices(identityUuids: string[]): Promise<Array<{ deviceId: string; did: string; identityUuid: string }>> {
    const phones = (await this.#db.query(
      `SELECT m.identity_uuid, m.did FROM app.members m JOIN app.member_contexts c USING (identity_uuid)
        WHERE m.identity_uuid = ANY($1) AND c.revoked_at IS NULL`, [identityUuids],
    )).rows;
    const browsers = (await this.#db.query(
      `SELECT d.id, d.identity_uuid, m.did FROM app.linked_devices d JOIN app.members m USING (identity_uuid)
        WHERE d.identity_uuid = ANY($1) AND d.revoked_at IS NULL AND d.expires_at > now() AND d.chat_agreement_key IS NOT NULL`, [identityUuids],
    )).rows;
    const out = [
      ...phones.map((p) => ({ deviceId: phoneId(p.identity_uuid), did: p.did as string, identityUuid: p.identity_uuid as string, kind: 'phone' })),
      ...browsers.map((b) => ({ deviceId: b.id as string, did: b.did as string, identityUuid: b.identity_uuid as string, kind: 'browser' })),
    ];
    for (const d of out) {
      await this.#db.query('INSERT INTO app.chat_devices (id, identity_uuid, kind) VALUES ($1, $2, $3) ON CONFLICT (id) DO NOTHING', [d.deviceId, d.identityUuid, d.kind]);
    }
    return out.map(({ deviceId, did, identityUuid }) => ({ deviceId, did, identityUuid }));
  }

  async #deviceOf(m: AuthedMember): Promise<string> {
    if (m.deviceId) {
      const d = (await this.#db.query('SELECT chat_agreement_key FROM app.linked_devices WHERE id = $1 AND revoked_at IS NULL', [m.deviceId])).rows[0];
      if (!d?.chat_agreement_key) throw new IdentityError('This browser was linked before chat existed. Sign out and link it again with your phone to use chat.', 409);
      await this.#db.query("INSERT INTO app.chat_devices (id, identity_uuid, kind) VALUES ($1, $2, 'browser') ON CONFLICT (id) DO NOTHING", [m.deviceId, m.identityUuid]);
      return m.deviceId;
    }
    const id = phoneId(m.identityUuid);
    await this.#db.query("INSERT INTO app.chat_devices (id, identity_uuid, kind) VALUES ($1, $2, 'phone') ON CONFLICT (id) DO NOTHING", [id, m.identityUuid]);
    return id;
  }

  async #member(m: AuthedMember, id: string) {
    const r = await this.#db.query(
      `SELECT v.* FROM app.conversations v JOIN app.conversation_members cm ON cm.conversation_id = v.id
        WHERE v.id = $1 AND cm.identity_uuid = $2 AND cm.left_epoch IS NULL`, [id, m.identityUuid],
    );
    if (!r.rowCount) throw new IdentityError('You are not in this conversation.', 403);
    return r.rows[0];
  }

  async #uuids(dids: unknown[]): Promise<string[]> {
    if (dids.some((d) => typeof d !== 'string')) throw new IdentityError('Expected member DIDs.');
    const r = await this.#db.query("SELECT did, identity_uuid FROM app.members WHERE did = ANY($1) AND kind = 'human'", [dids]);
    if (r.rowCount !== new Set(dids).size) throw new IdentityError('Everyone must be a person in this organization.', 404);
    return dids.map((d) => r.rows.find((x) => x.did === d)!.identity_uuid as string);
  }

  #notify(identityUuids: string[], event: Record<string, unknown>) {
    this.#bus.emit(identityUuids, { ...event, type: String(event.type) });
  }

  async #offlineDevices(identityUuids: string[]): Promise<Array<{ id: string; push_token: string }>> {
    if (!identityUuids.length) return [];
    return (await this.#db.query(
      'SELECT id, push_token FROM app.chat_devices WHERE identity_uuid = ANY($1) AND push_token IS NOT NULL AND revoked_at IS NULL', [identityUuids],
    )).rows.filter((d) => isPushHandle(d.push_token) && !this.#bus.isOnline(d.id));
  }

  /** Content-free push to devices that were not connected. */
  async #pushNewMessage(devices: Array<{ id: string; push_token: string }>, conversationId: string) {
    if (!devices.length) return;
    const org = (await this.#db.query('SELECT org_name FROM app.instance WHERE id = 1')).rows[0]?.org_name ?? 'CoActOS';
    // Nobody waits for it.
    void this.#push.send(devices.map((d) => ({
      to: d.push_token, kind: 'message' as const, title: org,
      data: { conversationId, instance: this.#domain },
    })));
  }

  async #tx(fn: (c: DbClient) => Promise<void>) {
    const c = await this.#db.connect();
    try {
      await c.query('BEGIN');
      await fn(c);
      await c.query('COMMIT');
    } catch (err) {
      await c.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      c.release();
    }
  }
}

const phoneId = (identityUuid: string) => `phone:${identityUuid}`;
const b64 = (b: Buffer | Uint8Array) => Buffer.from(b).toString('base64');
