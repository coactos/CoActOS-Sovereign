/**
 * Who the organization's admins are, and how that changes.
 *
 * A change is proposed by an admin and needs as many people to agree as the organization's rule asks;
 * each signs the same statement on their phone, under their own membership credential. A new admin then
 * signs that they accept, and shows that they are connected with a current admin if the rule wants that.
 * Only then is their membership credential replaced by one that says admin. The rule itself, and
 * stopping someone being an admin, change the same way. Anyone may step down, except the last admin.
 */
import { randomBytes } from 'node:crypto';
import {
  ADMIN_CHANGE, MAX_ADMIN_APPROVALS, describeAdminRule, sameAdminRule,
  type AdminChangeKind, type AdminChangeStatement, type AdminChangeStatus, type AdminChangeView, type AdminRule, type AdminsView, type MembershipLogEntry, type MembershipLogKind,
} from '@coactos/client-core/admins';
import { credentialDigest, verifyPeerVrc } from '@coactos/vta-core';
import type { Db } from '../db/sqlite.js';
import type { TrustDb } from '../trust/trust-db.js';
import { adminRule, type MembershipRegistry } from '../trust/membership-registry.js';
import type { SignatureService } from '../signatures/signature-service.js';
import type { NotificationService } from '../notifications/notification-service.js';
import { requireCircleAccess } from '../circles/circle-access.js';
import type { AuthedMember } from './member-service.js';
import { IdentityError, storedLog } from './member-identity.js';

interface Deps { db: Db; trust: TrustDb; registry: MembershipRegistry; signatures: SignatureService; notifications: NotificationService }
interface Row {
  id: string; change: AdminChangeKind; target: string | null; artifact: AdminChangeStatement; change_status: AdminChangeStatus;
  created_by: string; created_at: Date; expires_at: Date; others_asked_at: Date | null; target_asked_at: Date | null;
  known_by: string | null; known_digest: string | null;
}
interface Signed { identity_uuid: string; did: string; display_name: string; is_org_admin: boolean; kind: string; intent: string; signed_at: Date; vc: unknown }

const OPEN_DAYS = 30;
/** What every member may read of the membership record; the rest is for admins. */
const FOR_MEMBERS: readonly MembershipLogKind[] = ['founded', 'admin_added', 'admin_removed', 'admin_stepped_down', 'admin_rule'];

export class AdminService {
  readonly #d: Deps;
  readonly #db: Db;

  constructor(deps: Deps) {
    this.#d = deps;
    this.#db = deps.db;
    deps.signatures.onSigned(ADMIN_CHANGE, (c) => this.#advance(c.subjectId));
  }

  // ── reading ─────────────────────────────────────────────────────────────

  async list(m: AuthedMember): Promise<AdminsView<Date>> {
    const rule = await adminRule(this.#db);
    const rows = (await this.#db.query("SELECT * FROM app.admin_changes WHERE change_status = 'open' AND expires_at > now() ORDER BY created_at")).rows as Row[];
    const changes = [];
    for (const r of rows) if (this.#maySee(m, r)) changes.push(await this.#view(m, r));
    return { rule, admins: (await this.#admins()).map((a) => ({ did: a.did, displayName: a.display_name })), changes };
  }

  async get(m: AuthedMember, id: string): Promise<{ change: AdminChangeView<Date> }> {
    const r = await this.#row(id);
    if (!this.#maySee(m, r)) throw new IdentityError('No such change.', 404);
    return { change: await this.#view(m, r) };
  }

  /** The membership record: the organization's, or a formal group's for the people in it. */
  async record(m: AuthedMember, opts: { circleId?: string; before?: string }) {
    if (opts.circleId) await requireCircleAccess(this.#db, m, opts.circleId);
    const before = opts.before && /^\d+$/.test(opts.before) ? Number(opts.before) : undefined;
    return this.#d.registry.page({ circleId: opts.circleId ?? null, before, kinds: opts.circleId || m.isOrgAdmin ? undefined : FOR_MEMBERS });
  }

  // ── proposing and agreeing ──────────────────────────────────────────────

  /** Propose a change. Returns it with the proposer's own statement ready to sign. */
  async start(m: AuthedMember, body: { change?: unknown; did?: unknown; rule?: unknown }): Promise<{ id: string; ceremonyId: string }> {
    this.#adminOnly(m);
    const change = body.change;
    if (change !== 'add' && change !== 'remove' && change !== 'step_down' && change !== 'rule') throw new IdentityError('Unknown kind of change.');
    return this.#d.registry.serial(async () => {
      const rule = await adminRule(this.#db);
      const newRule = change === 'rule' ? readRule(body.rule) : null;
      if (newRule && sameAdminRule(newRule, rule)) throw new IdentityError('That is the rule already.', 409);
      const target = change === 'rule' ? null : await this.#person(change === 'step_down' ? m.did : body.did);
      if (change === 'add' && target!.is_org_admin) throw new IdentityError(`${target!.display_name} is already an admin.`, 409);
      if (change === 'remove' && !target!.is_org_admin) throw new IdentityError(`${target!.display_name} is not an admin.`, 409);
      if (change === 'remove' && target!.did === m.did) throw new IdentityError('To stop being an admin yourself, step down.', 409);
      if (change === 'step_down') await this.#notTheLast(m.identityUuid);

      const same = (await this.#db.query("SELECT * FROM app.admin_changes WHERE change_status = 'open' AND expires_at > now() AND target IS NOT DISTINCT FROM $1", [target?.identity_uuid ?? null])).rows[0] as Row | undefined;
      if (same) {
        if (same.change === change && same.created_by === m.identityUuid && change !== 'rule') return { id: same.id, ceremonyId: await this.#toSign(m, same, 'assent') };
        throw new IdentityError(target ? `A change about ${target.display_name} is already waiting. Finish or withdraw that one first.` : 'A change of this rule is already waiting. Finish or withdraw that one first.', 409);
      }
      const org = (await this.#db.query('SELECT org_name, vtn_did FROM app.instance WHERE id = 1')).rows[0];
      const id = randomBytes(9).toString('base64url');
      const now = new Date();
      const statement: AdminChangeStatement = {
        type: 'coactos-admin-change/v1', id, change, organization: { name: org.org_name, did: org.vtn_did },
        person: target ? { name: target.display_name, did: target.did } : null, rule, newRule,
        proposedBy: { name: m.displayName, did: m.did }, proposedAt: now.toISOString(),
      };
      await this.#db.query('INSERT INTO app.admin_changes (id, change, target, artifact, created_by, expires_at) VALUES ($1, $2, $3, $4, $5, $6)',
        [id, change, target?.identity_uuid ?? null, JSON.stringify(statement), m.identityUuid, new Date(now.getTime() + OPEN_DAYS * 86_400_000)]);
      return { id, ceremonyId: await this.#toSign(m, await this.#row(id), 'assent') };
    });
  }

  /** Agree to a change: returns what to sign on the phone. */
  async approve(m: AuthedMember, id: string): Promise<{ ceremonyId: string }> {
    const r = await this.#open(m, id);
    if (!await this.#mayApprove(m, r)) throw new IdentityError('This is not waiting for you.', 403);
    return { ceremonyId: await this.#toSign(m, r, 'assent') };
  }

  /** The new admin accepts: returns what to sign. `vrc`: the credential a current admin gave them, "I know this person", if the rule asks for one. */
  async accept(m: AuthedMember, id: string, body: { vrc?: unknown }): Promise<{ ceremonyId: string }> {
    const r = await this.#open(m, id);
    if (r.change !== 'add' || r.target !== m.identityUuid) throw new IdentityError('This is not waiting for you.', 403);
    const { missing } = await this.#tally(r);
    if (missing.admins || missing.members) throw new IdentityError('Not everyone who has to agree has signed yet.', 409);
    if (r.artifact.rule.connection) {
      const by = await this.#connection(m, body.vrc);
      await this.#db.query('UPDATE app.admin_changes SET known_by = $2, known_digest = $3 WHERE id = $1', [id, by.identityUuid, by.digest]);
    }
    return { ceremonyId: await this.#toSign(m, r, 'accept') };
  }

  async decline(m: AuthedMember, id: string) {
    const r = await this.#open(m, id);
    if (r.change !== 'add' || r.target !== m.identityUuid) throw new IdentityError('This is not waiting for you.', 403);
    await this.#close(r, 'declined');
    await this.#d.notifications.notify([r.created_by], { kind: 'org.admins', title: `${m.displayName} does not want to be an admin`, link: `admin-change/${id}`, actor: m.identityUuid });
    return this.get(m, id);
  }

  async withdraw(m: AuthedMember, id: string) {
    const r = await this.#open(m, id);
    if (r.created_by !== m.identityUuid) throw new IdentityError('Only the person who proposed this can withdraw it.', 403);
    await this.#close(r, 'withdrawn');
    return this.get(m, id);
  }

  /** Someone left the organization: what they proposed, and what was proposed about them, is off. */
  async memberLeft(identityUuid: string) {
    for (const r of (await this.#db.query("SELECT * FROM app.admin_changes WHERE change_status = 'open' AND (target = $1 OR created_by = $1)", [identityUuid])).rows) await this.#close(r as Row, 'withdrawn');
    // Fewer people may now be needed for the rest.
    await this.tick();
  }

  /** Every hour: let old proposals go, and finish a change that was interrupted. */
  async tick() {
    for (const r of (await this.#db.query("SELECT id FROM app.admin_changes WHERE change_status = 'open'")).rows) {
      await this.#advance(r.id).catch((err) => console.error('[members] could not finish a change of admins:', (err as Error).message));
    }
  }

  // ── making it so ────────────────────────────────────────────────────────

  /** After each signature: ask whoever is next, or make the change. Safe to repeat. */
  #advance(id: string): Promise<void> {
    return this.#d.registry.serial(async () => {
      const r = await this.#row(id);
      if (r.change_status !== 'open') return;
      if (r.expires_at.getTime() <= Date.now()) return this.#close(r, 'expired');
      const { registry, notifications } = this.#d;
      const s = r.artifact;
      const { missing, approvals, accepted } = await this.#tally(r);
      const link = `admin-change/${id}`;
      const by = (await registry.who(r.created_by))!;

      if (r.change === 'step_down') {
        if (!approvals.length) return;
        await this.#notTheLast(r.target!);
        await registry.setAdmin({ circleId: null, identityUuid: r.target!, member: s.person!, admin: false, by: s.person, signatures: evidence(approvals) });
        await this.#repeat(r.target!, false);
        await this.#close(r, 'done');
        await notifications.notify((await this.#admins()).map((a) => a.identity_uuid), { kind: 'org.admins', title: `${s.person!.name} is no longer an admin`, body: 'They stepped down.', link: 'admins', actor: r.target });
        return;
      }
      if (missing.admins || missing.members) {
        if (approvals.length && !r.others_asked_at) {
          await this.#db.query('UPDATE app.admin_changes SET others_asked_at = now() WHERE id = $1', [id]);
          const asked = (await this.#eligible(r)).filter((p) => (p.is_org_admin ? missing.admins : missing.members) && !approvals.some((a) => a.identity_uuid === p.identity_uuid));
          await notifications.notify(asked.map((p) => p.identity_uuid), { kind: 'org.admins', title: `Do you agree? ${headline(s)}`, body: `${by.name} proposed it. Read it and sign on your phone.`, link, actor: r.created_by });
        }
        return;
      }
      if (r.change === 'add') {
        if (!accepted) {
          if (r.target_asked_at) return;
          await this.#db.query('UPDATE app.admin_changes SET target_asked_at = now() WHERE id = $1', [id]);
          await notifications.notify([r.target!], { kind: 'org.admins', title: `Will you be an admin of ${s.organization.name}?`, body: `${by.name} proposed it, and everyone who has to agree has signed.`, link, actor: r.created_by });
          return;
        }
        const knows = r.known_by ? (await this.#admins()).find((a) => a.identity_uuid === r.known_by) : undefined;
        if (s.rule.connection && !knows) {
          // The admin they are connected with stopped being one in the meantime: they have to show another.
          await this.#db.query('DELETE FROM app.admin_change_signatures WHERE change_id = $1 AND identity_uuid = $2', [id, r.target]);
          return;
        }
        await registry.setAdmin({
          circleId: null, identityUuid: r.target!, member: s.person!, admin: true, by, signatures: evidence(approvals, accepted),
          knownBy: s.rule.connection ? { did: knows!.did, name: knows!.display_name, credentialDigest: r.known_digest! } : null,
        });
        await this.#repeat(r.target!, true);
      } else if (r.change === 'remove') {
        await this.#notTheLast(r.target!);
        await registry.setAdmin({ circleId: null, identityUuid: r.target!, member: s.person!, admin: false, by, signatures: evidence(approvals) });
        await this.#repeat(r.target!, false);
      } else {
        const n = s.newRule!;
        await registry.ruleChanged(by, n, evidence(approvals));
        await this.#db.query(
          `INSERT INTO app.org_admin_rule (id, need_admins, need_members, need_connection) VALUES (1, $1, $2, $3)
           ON CONFLICT (id) DO UPDATE SET need_admins = EXCLUDED.need_admins, need_members = EXCLUDED.need_members, need_connection = EXCLUDED.need_connection, updated_at = now()`,
          [n.admins, n.members, n.connection]);
        // The others were proposed under the old rule.
        for (const o of (await this.#db.query("SELECT * FROM app.admin_changes WHERE change_status = 'open' AND id <> $1 AND change <> 'step_down'", [id])).rows) await this.#close(o as Row, 'replaced');
      }
      await this.#close(r, 'done');
      await notifications.notify([...new Set([...(await this.#admins()).map((a) => a.identity_uuid), ...(r.target ? [r.target] : [])])], {
        kind: 'org.admins', title: r.change === 'add' ? `${s.person!.name} is now an admin` : r.change === 'remove' ? `${s.person!.name} is no longer an admin` : 'How admins are added has changed',
        body: r.change === 'rule' ? describeAdminRule(s.newRule!) : '', link: 'admins',
      });
    });
  }

  /** The app's own list of members repeats what the credential says. */
  async #repeat(identityUuid: string, admin: boolean) {
    await this.#db.query('UPDATE app.members SET is_org_admin = $2 WHERE identity_uuid = $1', [identityUuid, admin]);
  }

  async #close(r: Row, status: AdminChangeStatus) {
    await this.#db.query('UPDATE app.admin_changes SET change_status = $2, closed_at = now() WHERE id = $1', [r.id, status]);
    // What was signed for a change that did not happen no longer counts; what nobody signed is not asked for any more.
    for (const c of (await this.#db.query(
      `SELECT x.ceremony_id, c.status FROM app.admin_change_signatures x JOIN app.signature_ceremonies c ON c.id = x.ceremony_id WHERE x.change_id = $1`, [r.id])).rows) {
      if (status !== 'done' || c.status === 'open') await this.#d.signatures.revoke(c.ceremony_id, status === 'done' ? 'the change was made without it' : 'the change was not made');
    }
  }

  // ── counting ────────────────────────────────────────────────────────────

  async #tally(r: Row) {
    const signed = (await this.#db.query(
      `SELECT x.identity_uuid, m.did, m.display_name, m.is_org_admin, m.kind, s.intent, s.signed_at, s.vc
         FROM app.admin_change_signatures x JOIN app.ceremony_signers s ON s.ceremony_id = x.ceremony_id JOIN app.members m ON m.identity_uuid = x.identity_uuid
        WHERE x.change_id = $1 AND s.signed_at IS NOT NULL AND s.revoked_at IS NULL ORDER BY s.signed_at, x.rowid`, [r.id],
    )).rows as Signed[];
    // Only people who are still here count, as what they are now.
    const approvals = signed.filter((s) => s.intent === 'assent' && s.kind === 'human');
    const who = await this.#eligible(r);
    const need = (n: number, admin: boolean) => Math.max(0, Math.min(n, who.filter((p) => p.is_org_admin === admin).length) - approvals.filter((a) => a.is_org_admin === admin).length);
    const { rule } = r.artifact;
    return { approvals, accepted: signed.find((s) => s.intent === 'accept' && s.kind === 'human'), missing: r.change === 'step_down' ? { admins: 0, members: 0 } : { admins: need(rule.admins, true), members: need(rule.members, false) } };
  }

  /** Whose agreement can count: everyone but the person it is about. */
  async #eligible(r: Row): Promise<Array<{ identity_uuid: string; is_org_admin: boolean }>> {
    return (await this.#db.query("SELECT identity_uuid, is_org_admin FROM app.members WHERE kind = 'human' AND identity_uuid IS DISTINCT FROM $1", [r.target])).rows;
  }

  async #mayApprove(m: AuthedMember, r: Row): Promise<boolean> {
    if (r.change_status !== 'open') return false;
    const { approvals, missing } = await this.#tally(r);
    if (approvals.some((a) => a.identity_uuid === m.identityUuid)) return false;
    if (r.change === 'step_down') return r.target === m.identityUuid;
    return r.target !== m.identityUuid && (m.isOrgAdmin ? missing.admins : missing.members) > 0;
  }

  async #view(m: AuthedMember, r: Row): Promise<AdminChangeView<Date>> {
    const { approvals, missing } = await this.#tally(r);
    const live = r.change_status === 'open' && r.expires_at.getTime() > Date.now();
    const agreed = !missing.admins && !missing.members && approvals.length > 0;
    const waitingForPerson = live && r.change === 'add' && agreed;
    return {
      id: r.id, change: r.change, status: live || r.change_status !== 'open' ? r.change_status : 'expired', statement: r.artifact, createdAt: r.created_at, expiresAt: r.expires_at,
      approvals: approvals.map((a) => ({ did: a.did, displayName: a.display_name, as: a.is_org_admin ? 'admin' as const : 'member' as const, at: a.signed_at })),
      missing, waitingForPerson,
      you: { canApprove: live && await this.#mayApprove(m, r), canAccept: waitingForPerson && r.target === m.identityUuid, canWithdraw: live && r.created_by === m.identityUuid },
    };
  }

  // ── helpers ─────────────────────────────────────────────────────────────

  /** Admins, the person it is about, and members when their agreement counts. */
  #maySee(m: AuthedMember, r: Row): boolean {
    return m.isOrgAdmin || r.target === m.identityUuid || r.created_by === m.identityUuid || r.artifact.rule.members > 0;
  }

  /** The statement for this person to sign, asked for once. */
  async #toSign(m: AuthedMember, r: Row, intent: 'assent' | 'accept'): Promise<string> {
    const old = (await this.#db.query(
      'SELECT x.ceremony_id, c.status FROM app.admin_change_signatures x JOIN app.signature_ceremonies c ON c.id = x.ceremony_id WHERE x.change_id = $1 AND x.identity_uuid = $2', [r.id, m.identityUuid])).rows[0];
    if (old?.status === 'open') return old.ceremony_id;
    if (old) throw new IdentityError('You have signed this already.', 409);
    const org = r.artifact.organization.did;
    const ceremonyId = await this.#d.signatures.create(this.#db, {
      artifactType: ADMIN_CHANGE, artifactId: `urn:coactos:${org}:${ADMIN_CHANGE}:${r.id}`, artifact: r.artifact, subjectId: r.id, createdBy: r.created_by,
      signers: [{ identityUuid: m.identityUuid, intent, communityDid: org }],
    });
    await this.#db.query('INSERT INTO app.admin_change_signatures (change_id, identity_uuid, ceremony_id) VALUES ($1, $2, $3)', [r.id, m.identityUuid, ceremonyId]);
    return ceremonyId;
  }

  /** Check that a current admin has signed that they know this person. Only its digest is kept. */
  async #connection(m: AuthedMember, vrc: unknown): Promise<{ identityUuid: string; digest: string }> {
    const issuer = (vrc as { issuer?: unknown } | null)?.issuer;
    const admin = typeof issuer === 'string' ? (await this.#admins()).find((a) => a.did === issuer) : undefined;
    if (!admin) throw new IdentityError('This organization asks a new admin to be connected with a current admin. Connect with one first, then accept.', 409);
    try {
      verifyPeerVrc(vrc, await storedLog(this.#d.trust.ds, admin.did), { issuer: admin.did, subject: m.did });
    } catch {
      throw new IdentityError(`Your connection with ${admin.display_name} could not be checked. Connect again, then accept.`, 409);
    }
    return { identityUuid: admin.identity_uuid, digest: credentialDigest(vrc as never) };
  }

  async #admins(): Promise<Array<{ identity_uuid: string; did: string; display_name: string }>> {
    return (await this.#db.query("SELECT identity_uuid, did, display_name FROM app.members WHERE is_org_admin AND kind = 'human' ORDER BY joined_at, rowid")).rows;
  }

  async #notTheLast(identityUuid: string) {
    if (!(await this.#admins()).some((a) => a.identity_uuid !== identityUuid)) throw new IdentityError('An organization needs at least one admin. Make someone else an admin first.', 409);
  }

  #adminOnly(m: AuthedMember) {
    if (!m.isOrgAdmin) throw new IdentityError('Only an organization admin can propose this.', 403);
  }

  async #person(did: unknown) {
    const r = typeof did === 'string' ? (await this.#db.query("SELECT identity_uuid, did, display_name, is_org_admin, kind FROM app.members WHERE did = $1 AND kind <> 'former'", [did])).rows[0] : undefined;
    if (!r) throw new IdentityError('No such member.', 404);
    if (r.kind !== 'human') throw new IdentityError('An AI agent cannot be an admin.', 409);
    return r as { identity_uuid: string; did: string; display_name: string; is_org_admin: boolean };
  }

  async #row(id: string): Promise<Row> {
    const r = (await this.#db.query('SELECT * FROM app.admin_changes WHERE id = $1', [id])).rows[0] as Row | undefined;
    if (!r) throw new IdentityError('No such change.', 404);
    return r;
  }

  async #open(m: AuthedMember, id: string): Promise<Row> {
    const r = await this.#row(id);
    if (!this.#maySee(m, r)) throw new IdentityError('No such change.', 404);
    if (r.change_status !== 'open' || r.expires_at.getTime() <= Date.now()) throw new IdentityError('This is no longer waiting for anyone.', 409);
    return r;
  }
}

function readRule(v: unknown): AdminRule {
  const r = (v ?? {}) as Record<string, unknown>;
  const n = (x: unknown, min: number) => Number.isInteger(x) && (x as number) >= min && (x as number) <= MAX_ADMIN_APPROVALS;
  if (!n(r.admins, 1) || !n(r.members, 0) || typeof r.connection !== 'boolean') throw new IdentityError(`The rule needs 1 to ${MAX_ADMIN_APPROVALS} admins, up to ${MAX_ADMIN_APPROVALS} other members, and whether a connection is asked for.`);
  return { admins: r.admins as number, members: r.members as number, connection: r.connection };
}

const headline = (s: AdminChangeStatement) =>
  s.change === 'add' ? `${s.person!.name} becomes an admin` : s.change === 'remove' ? `${s.person!.name} stops being an admin` : 'The rule for admins changes';

const evidence = (approvals: Signed[], accepted?: Signed): MembershipLogEntry['signatures'] => [
  ...approvals.map((a) => ({ did: a.did, name: a.display_name, as: a.is_org_admin ? 'admin' as const : 'member' as const, vc: a.vc })),
  ...(accepted ? [{ did: accepted.did, name: accepted.display_name, as: 'person' as const, vc: accepted.vc }] : []),
];
