/**
 * Peer relationship ceremonies, relayed (plan Phase 11, divergence D17).
 *
 * Two members confirm they know each other and each mints a peer VRC (a
 * RelationshipCredential) about the other on their phone. The instance:
 * - pairs them, in person (one scans the other's QR code; both screens show
 *   the same safety code) or relayed (from someone's member page);
 * - checks and passes on the signed request and acceptance;
 * - checks and passes on each person's VRC, and deletes it once the other
 *   person's phone has it. The credentials live in each person's wallet.
 */
import { createHash, randomBytes } from 'node:crypto';
import { handshakeDigest, verifyHandshake, verifyPeerVrc, encodeRotationLogEntry, type SignedHandshake } from '@coactos/vta-core';
import type { DataSource } from '@coactos/vta-core';
import type { Db } from '../db/sqlite.js';
import { IdentityError, storedLog } from '../identity/member-identity.js';
import type { AuthedMember } from '../identity/member-service.js';
import type { NotificationService } from '../notifications/notification-service.js';

const newId = () => randomBytes(9).toString('base64url');
const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
const IN_PERSON_MINUTES = 10;
const RELAYED_DAYS = 14;

export class RelationshipService {
  readonly #db: Db;
  readonly #trust: DataSource;
  readonly #notifications: NotificationService;
  readonly #domain: string;
  readonly #publicUrl: string;

  constructor(deps: { db: Db; trust: DataSource; notifications: NotificationService; domain: string; publicUrl: string }) {
    this.#db = deps.db;
    this.#trust = deps.trust;
    this.#notifications = deps.notifications;
    this.#domain = deps.domain;
    this.#publicUrl = deps.publicUrl;
  }

  /** A member's mirrored relationships (P2) — what a linked browser sees. */
  async listMine(m: AuthedMember) {
    const rows = (await this.#db.query(
      'SELECT peer_did, peer_name, status FROM app.member_relationships WHERE identity_uuid = $1 ORDER BY lower(peer_name)', [m.identityUuid],
    )).rows;
    return { relationships: rows.map((r) => ({ peerDid: r.peer_did, peerName: r.peer_name, status: r.status })) };
  }

  /** Replace the member's mirrored relationships with the list their device pushed. */
  async replaceMine(m: AuthedMember, body: { relationships?: unknown }) {
    const list = Array.isArray(body.relationships) ? body.relationships as Array<{ peerDid?: unknown; peerName?: unknown; status?: unknown }> : [];
    await this.#db.query('DELETE FROM app.member_relationships WHERE identity_uuid = $1', [m.identityUuid]);
    for (const r of list) {
      const did = typeof r.peerDid === 'string' ? r.peerDid.trim() : '';
      if (!did) continue;
      const name = typeof r.peerName === 'string' ? r.peerName.slice(0, 200) : '';
      const status = typeof r.status === 'string' ? r.status.slice(0, 40) : 'active';
      await this.#db.query(
        'INSERT INTO app.member_relationships (identity_uuid, peer_did, peer_name, status) VALUES ($1, $2, $3, $4)',
        [m.identityUuid, did, name, status],
      );
    }
    return this.listMine(m);
  }


  /** Start: in person (a QR code for the other person to scan) or relayed to a member by DID. */
  async create(m: AuthedMember, body: { did?: unknown }) {
    const id = newId();
    const nonce = randomBytes(16).toString('base64url');
    if (typeof body.did === 'string' && body.did) {
      const peer = (await this.#db.query('SELECT identity_uuid FROM app.members WHERE did = $1', [body.did])).rows[0];
      if (!peer) throw new IdentityError('No such member.', 404);
      if (peer.identity_uuid === m.identityUuid) throw new IdentityError('You cannot connect with yourself.');
      await this.#db.query(
        `INSERT INTO app.relationship_sessions (id, method, nonce, initiator, responder, status, expires_at)
         VALUES ($1, 'relayed', $2, $3, $4, 'paired', now() + interval '${RELAYED_DAYS} days')`,
        [id, nonce, m.identityUuid, peer.identity_uuid],
      );
      return { ...(await this.get(m, id)), link: null };
    }
    const token = randomBytes(24).toString('base64url');
    await this.#db.query(
      `INSERT INTO app.relationship_sessions (id, method, token_hash, nonce, initiator, expires_at)
       VALUES ($1, 'in_person', $2, $3, $4, now() + interval '${IN_PERSON_MINUTES} minutes')`,
      [id, sha256(token), nonce, m.identityUuid],
    );
    const link = `coactos://connect?instance=${encodeURIComponent(this.#publicUrl)}&token=${encodeURIComponent(token)}`;
    return { ...(await this.get(m, id)), link };
  }

  /** The other person scanned the QR code. */
  async join(m: AuthedMember, body: { token?: unknown }) {
    if (typeof body.token !== 'string') throw new IdentityError('token is required');
    const s = (await this.#db.query(
      "SELECT * FROM app.relationship_sessions WHERE token_hash = $1 AND method = 'in_person'", [sha256(body.token)],
    )).rows[0];
    if (!s || new Date(s.expires_at) < new Date()) throw new IdentityError('This code has expired. Ask them to show a new one.', 404);
    if (s.initiator === m.identityUuid) throw new IdentityError('That is your own code: the other person scans it.');
    if (s.responder && s.responder !== m.identityUuid) throw new IdentityError('Someone else already used this code.', 409);
    if (!s.responder) {
      // The code works once; the ceremony itself gets a fresh 10 minutes.
      await this.#db.query(
        `UPDATE app.relationship_sessions SET responder = $2, status = 'paired', token_hash = NULL, expires_at = now() + interval '${IN_PERSON_MINUTES} minutes'
          WHERE id = $1 AND responder IS NULL`, [s.id, m.identityUuid],
      );
    }
    return this.get(m, s.id);
  }

  async get(m: AuthedMember, id: string) {
    const s = await this.#mine(m, id);
    const role = s.initiator === m.identityUuid ? 'initiator' : 'responder';
    const peerUuid = role === 'initiator' ? s.responder : s.initiator;
    const people = (await this.#db.query('SELECT identity_uuid, did, display_name FROM app.members WHERE identity_uuid = ANY($1)', [[s.initiator, s.responder].filter(Boolean)])).rows;
    const who = (u: string | null) => {
      const p = people.find((x) => x.identity_uuid === u);
      return p ? { did: p.did as string, displayName: p.display_name as string } : null;
    };
    const expired = new Date(s.expires_at) < new Date() && !['completed', 'declined', 'cancelled'].includes(s.status);
    const peerWho = who(peerUuid);
    const peerRotationLog = peerWho ? await this.#peerRotationLog(peerWho.did) : null;
    return {
      session: {
        id: s.id as string, method: s.method as 'in_person' | 'relayed', status: (expired ? 'expired' : s.status) as string,
        instance: this.#domain, nonce: s.nonce as string, you: role as 'initiator' | 'responder',
        me: who(m.identityUuid)!, peer: peerWho,
        /** The other person's identity material, so each phone can finish the ceremony. */
        peerRotationLog,
        request: s.request as SignedHandshake | null, accept: s.accept as SignedHandshake | null,
        /** The other person's VRC about you, while it waits for your phone. */
        peerVrc: (role === 'initiator' ? s.responder_vrc : s.initiator_vrc) ?? null,
        youUploaded: Boolean(role === 'initiator' ? s.initiator_vrc || s.responder_received : s.responder_vrc || s.initiator_received),
        youReceived: Boolean(role === 'initiator' ? s.initiator_received : s.responder_received),
        expiresAt: s.expires_at as Date, createdAt: s.created_at as Date,
      },
    };
  }

  /** Ceremonies waiting for this person (to accept, or to finish on their phone). */
  async pending(m: AuthedMember) {
    const rows = (await this.#db.query(
      `SELECT id FROM app.relationship_sessions
        WHERE (initiator = $1 OR responder = $1) AND expires_at > now() AND status IN ('paired', 'requested', 'accepted')
        ORDER BY created_at DESC LIMIT 50`, [m.identityUuid],
    )).rows;
    const out = [];
    for (const r of rows) out.push((await this.get(m, r.id)).session);
    return { sessions: out };
  }

  async request(m: AuthedMember, id: string, body: { signed?: unknown }) {
    const s = await this.#live(m, id);
    if (s.initiator !== m.identityUuid) throw new IdentityError('Only the person who started this can send the request.', 403);
    if (!s.responder) throw new IdentityError('Nobody has scanned your code yet.', 409);
    if (s.request) throw new IdentityError('Already sent.', 409);
    const [me, peer] = await this.#dids([s.initiator, s.responder]);
    await this.#check(body.signed, me, { type: 'coactos-relationship-request', session: id, nonce: s.nonce, from: me, to: peer });
    await this.#db.query("UPDATE app.relationship_sessions SET request = $2, status = 'requested' WHERE id = $1", [id, JSON.stringify(body.signed)]);
    if (s.method === 'relayed') {
      await this.#notifications.notify([s.responder], {
        kind: 'relationship.requested', title: `${m.displayName} says you know each other`,
        body: 'Confirm on your phone if you know them: you will each hold a signed credential of it.', link: `connection/${id}`, actor: m.identityUuid,
      });
    }
    return this.get(m, id);
  }

  async accept(m: AuthedMember, id: string, body: { signed?: unknown }) {
    const s = await this.#live(m, id);
    if (s.responder !== m.identityUuid) throw new IdentityError('Only the other person can accept.', 403);
    if (!s.request) throw new IdentityError('Wait for them to confirm first.', 409);
    if (s.accept) throw new IdentityError('Already accepted.', 409);
    const [initiator, me] = await this.#dids([s.initiator, s.responder]);
    await this.#check(body.signed, me, {
      type: 'coactos-relationship-accept', session: id, nonce: s.nonce, from: me, to: initiator, requestDigest: handshakeDigest((s.request as SignedHandshake).message),
    });
    await this.#db.query("UPDATE app.relationship_sessions SET accept = $2, status = 'accepted' WHERE id = $1", [id, JSON.stringify(body.signed)]);
    await this.#notifications.notify([s.initiator], {
      kind: 'relationship.accepted', title: `${m.displayName} confirmed you know each other`, body: 'Open it on your phone to finish.', link: `connection/${id}`, actor: m.identityUuid,
    });
    return this.get(m, id);
  }

  /** A person's own VRC about the other: checked, then held until the other phone has it. */
  async uploadVrc(m: AuthedMember, id: string, body: { vc?: unknown }) {
    const s = await this.#mine(m, id);
    if (s.status !== 'accepted' && s.status !== 'completed') throw new IdentityError('The handshake is not finished yet.', 409);
    const iAmInitiator = s.initiator === m.identityUuid;
    if (iAmInitiator ? s.initiator_vrc || s.responder_received : s.responder_vrc || s.initiator_received) return this.get(m, id);
    const [initiator, responder] = await this.#dids([s.initiator, s.responder]);
    const me = iAmInitiator ? initiator : responder;
    try {
      verifyPeerVrc(body.vc, await storedLog(this.#trust, me), {
        issuer: me, subject: iAmInitiator ? responder : initiator,
        rfiDigest: handshakeDigest((s.request as SignedHandshake).message), rfaReplyDigest: handshakeDigest((s.accept as SignedHandshake).message),
      });
    } catch (err) {
      throw new IdentityError(`That credential does not check out: ${(err as Error).message}`);
    }
    await this.#db.query(`UPDATE app.relationship_sessions SET ${iAmInitiator ? 'initiator_vrc' : 'responder_vrc'} = $2 WHERE id = $1`, [id, JSON.stringify(body.vc)]);
    return this.get(m, id);
  }

  /** This person's phone now holds the other's VRC: stop relaying it; finished once both have theirs. */
  async received(m: AuthedMember, id: string) {
    const s = await this.#mine(m, id);
    const iAmInitiator = s.initiator === m.identityUuid;
    if (!(iAmInitiator ? s.responder_vrc : s.initiator_vrc)) throw new IdentityError('There is nothing waiting for you.', 409);
    const r = (await this.#db.query(
      `UPDATE app.relationship_sessions SET ${iAmInitiator ? 'initiator_received = true, responder_vrc = NULL' : 'responder_received = true, initiator_vrc = NULL'}
        WHERE id = $1 RETURNING initiator_received AND responder_received AS done`, [id],
    )).rows[0];
    if (r.done) {
      await this.#db.query("UPDATE app.relationship_sessions SET status = 'completed', completed_at = now(), request = NULL, accept = NULL WHERE id = $1", [id]);
      const names = (await this.#db.query('SELECT identity_uuid, display_name FROM app.members WHERE identity_uuid = ANY($1)', [[s.initiator, s.responder]])).rows;
      const name = (u: string) => names.find((x) => x.identity_uuid === u)?.display_name ?? 'them';
      await this.#notifications.notify([s.initiator], { kind: 'relationship.completed', title: `You and ${name(s.responder)} are connected`, body: 'Each of you holds a signed credential of it.', link: 'wallet' });
      await this.#notifications.notify([s.responder], { kind: 'relationship.completed', title: `You and ${name(s.initiator)} are connected`, body: 'Each of you holds a signed credential of it.', link: 'wallet' });
    }
    return this.get(m, id);
  }

  async decline(m: AuthedMember, id: string) {
    const s = await this.#mine(m, id);
    if (s.status === 'completed') throw new IdentityError('This connection is already made.', 409);
    const status = s.responder === m.identityUuid ? 'declined' : 'cancelled';
    await this.#db.query(
      'UPDATE app.relationship_sessions SET status = $2, request = NULL, accept = NULL, initiator_vrc = NULL, responder_vrc = NULL, token_hash = NULL WHERE id = $1', [id, status],
    );
    return this.get(m, id);
  }

  async #check(signed: unknown, signerDid: string, expect: { type: SignedHandshake['message']['type']; session: string; nonce: string; from: string; to: string; requestDigest?: string }) {
    try {
      verifyHandshake(signed as SignedHandshake, await storedLog(this.#trust, signerDid), { ...expect, instance: this.#domain });
    } catch (err) {
      throw new IdentityError(`That confirmation does not check out: ${(err as Error).message}`);
    }
  }

  async #dids(uuids: string[]): Promise<string[]> {
    const rows = (await this.#db.query('SELECT identity_uuid, did FROM app.members WHERE identity_uuid = ANY($1)', [uuids])).rows;
    return uuids.map((u) => rows.find((r) => r.identity_uuid === u)!.did as string);
  }

  /** A member's rotation log in wire form (base64 entries) for their peer to verify against. */
  async #peerRotationLog(did: string): Promise<string[]> {
    const log = await storedLog(this.#trust, did);
    return log.map((e) => Buffer.from(encodeRotationLogEntry(e)).toString('base64'));
  }

  async #mine(m: AuthedMember, id: string) {
    const s = (await this.#db.query('SELECT * FROM app.relationship_sessions WHERE id = $1 AND (initiator = $2 OR responder = $2)', [id, m.identityUuid])).rows[0];
    if (!s) throw new IdentityError('No such connection.', 404);
    return s;
  }

  async #live(m: AuthedMember, id: string) {
    const s = await this.#mine(m, id);
    if (['completed', 'declined', 'cancelled'].includes(s.status)) throw new IdentityError('This connection is closed.', 409);
    if (new Date(s.expires_at) < new Date()) throw new IdentityError('This connection attempt expired. Start again.', 409);
    return s;
  }
}
