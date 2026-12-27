/**
 * Agreements (plan §5.5): charters, norms and codes, signed by a live set of
 * people: a group's current members, the whole organization, or named people.
 *
 * - A version is drafted (editable), then published: its text is frozen as the
 *   artifact everyone signs, and the signer set at that moment must ratify it
 *   (all of them, or a majority). People who leave meanwhile drop off.
 * - Once ratified the version is active and supersedes the previous one (whose
 *   signatures stay valid for its own text). Until then the previous version
 *   stays in force.
 * - People who join later are outstanding signers of the version in force and
 *   are asked to sign; leavers are no longer outstanding, their signature stays
 *   in the history.
 * - Each signature is a Verified Signature Credential (intent "assent") made on
 *   the signer's phone through a one-person ceremony. Withdrawing a signature,
 *   or retiring the agreement, revokes it.
 * - Drafting, publishing, revising and retiring follow the governance rules
 *   (agreement.manage). A group's agreements are read by its members,
 *   organization admins and the people who sign them; organization-level ones
 *   by everyone.
 */
import { randomBytes } from 'node:crypto';
import { isAgreementKind, type SignerScope } from '@coactos/client-core/agreements';
import type { Db, DbClient } from '../db/sqlite.js';
import { IdentityError } from '../identity/member-identity.js';
import type { AuthedMember } from '../identity/member-service.js';
import { canAccessCircle, openCircleSql, requireCircleAccess } from '../circles/circle-access.js';
import { isPerson } from '../agents/agent-standing.js';
import type { GovernanceService } from '../governance/governance-service.js';
import { signingCommunity, type SignatureService } from '../signatures/signature-service.js';
import type { NotificationService } from '../notifications/notification-service.js';

const SCOPES = new Set(['group', 'org', 'people']);

/** SQL: member $1 is one of the people agreement `a` asks to sign, or has signed it. */
const SIGNER_SQL = `(a.signer_scope = 'org'
  OR (a.signer_scope = 'people' AND EXISTS (SELECT 1 FROM app.agreement_named_signers n WHERE n.agreement_id = a.id AND n.identity_uuid = $1))
  OR EXISTS (SELECT 1 FROM app.agreement_signatures s WHERE s.agreement_id = a.id AND s.identity_uuid = $1))`;

type VersionStatus = 'draft' | 'pending' | 'active' | 'superseded' | 'retired';

export class AgreementService {
  readonly #db: Db;
  readonly #gov: GovernanceService;
  readonly #sig: SignatureService;
  readonly #notify: NotificationService['notify'];

  constructor(deps: { db: Db; governance: GovernanceService; signatures: SignatureService; notifications?: NotificationService }) {
    this.#db = deps.db;
    this.#gov = deps.governance;
    this.#sig = deps.signatures;
    this.#notify = deps.notifications ? deps.notifications.notify.bind(deps.notifications) : async () => {};
    this.#sig.onSigned('agreement', async (c, signer) => {
      const [agreementId, v] = c.subjectId.split(':');
      await this.#db.query(
        'UPDATE app.agreement_signatures SET signed_at = now() WHERE agreement_id = $1 AND version = $2 AND identity_uuid = $3 AND ceremony_id = $4',
        [agreementId, Number(v), signer.identityUuid, c.id],
      );
      await this.#maybeRatify(agreementId, Number(v));
    });
  }

  // ── reading ─────────────────────────────────────────────────────────────

  async list(m: AuthedMember, opts: { circleId?: string | null } = {}) {
    if (opts.circleId) await requireCircleAccess(this.#db, m, opts.circleId);
    const params: unknown[] = [m.identityUuid, m.isOrgAdmin];
    let where = `WHERE (${openCircleSql('a.circle_id', '$1', '$2')} OR ${SIGNER_SQL})`;
    if (opts.circleId === null) where += ' AND a.circle_id IS NULL';
    else if (opts.circleId) { params.push(opts.circleId); where += ' AND a.circle_id = $3'; }
    const rows = (await this.#db.query(
      `SELECT a.*, c.name AS circle_name FROM app.agreements a LEFT JOIN app.circles c ON c.id = a.circle_id ${where}
        ORDER BY (a.retired_at IS NULL) DESC, a.updated_at DESC LIMIT 200`, params,
    )).rows;
    const out = [];
    for (const a of rows) {
      const versions = await this.#versions(a.id);
      const focus = this.#focus(versions);
      out.push({
        id: a.id as string, circleId: a.circle_id as string | null, circleName: a.circle_name as string | null,
        kind: a.kind, title: (focus ?? versions[versions.length - 1])?.title ?? a.title, retired: Boolean(a.retired_at),
        activeVersion: versions.find((v) => v.status === 'active')?.version ?? null,
        pendingVersion: versions.find((v) => v.status === 'pending')?.version ?? null,
        hasDraft: versions.some((v) => v.status === 'draft'),
        youNeedToSign: focus ? await this.#outstanding(a, focus.version, m.identityUuid) : false,
      });
    }
    return { agreements: out };
  }

  /** Agreements waiting for this member's signature (the version in force, or the one being ratified). */
  async toSign(m: AuthedMember) {
    const { agreements } = await this.list(m);
    return { agreements: agreements.filter((a) => a.youNeedToSign) };
  }

  async get(m: AuthedMember, id: string) {
    const a = await this.#visible(m, id);
    const versions = await this.#versions(id);
    const focus = this.#focus(versions);
    const live = await this.#liveSet(a);
    const names = new Map((await this.#db.query('SELECT identity_uuid, did, display_name FROM app.members')).rows
      .map((r) => [r.identity_uuid as string, { did: r.did as string, displayName: r.display_name as string }]));
    const sigs = (await this.#db.query(
      `SELECT s.version, s.identity_uuid, s.ceremony_id, s.signed_at, s.withdrawn_at, s.withdraw_reason
         FROM app.agreement_signatures s WHERE s.agreement_id = $1 ORDER BY s.signed_at NULLS LAST`, [id],
    )).rows;
    const signersOf = (version: number) => {
      const v = versions.find((x) => x.version === version)!;
      const valid = sigs.filter((s) => s.version === version && s.signed_at && !s.withdrawn_at);
      const everyone = new Set<string>([...live, ...valid.map((s) => s.identity_uuid as string)]);
      return [...everyone].map((u) => {
        const s = valid.find((x) => x.identity_uuid === u);
        const withdrawn = sigs.find((x) => x.version === version && x.identity_uuid === u && x.withdrawn_at);
        return {
          ...(names.get(u) ?? { did: '', displayName: '?' }),
          status: s ? 'signed' as const : withdrawn ? 'withdrawn' as const : 'outstanding' as const,
          signedAt: s?.signed_at ?? null,
          ceremonyId: (s?.ceremony_id ?? null) as string | null,
          currentMember: live.includes(u),
          ratifier: v.ratifiers.includes(u),
        };
      }).sort((x, y) => Number(y.status === 'signed') - Number(x.status === 'signed') || x.displayName.localeCompare(y.displayName));
    };
    const named = a.signer_scope === 'people'
      ? (await this.#db.query('SELECT identity_uuid FROM app.agreement_named_signers WHERE agreement_id = $1', [id])).rows.map((r) => names.get(r.identity_uuid)!)
      : [];
    const circle = a.circle_id ? (await this.#db.query('SELECT name FROM app.circles WHERE id = $1', [a.circle_id])).rows[0] : null;
    const mySig = focus ? sigs.find((s) => s.version === focus.version && s.identity_uuid === m.identityUuid && !s.withdrawn_at) : undefined;
    return {
      agreement: {
        id: a.id as string, circleId: a.circle_id as string | null, circleName: circle?.name ?? null, kind: a.kind,
        signerScope: a.signer_scope as SignerScope, threshold: a.threshold as 'all' | 'majority', namedSigners: named,
        retired: Boolean(a.retired_at), createdAt: a.created_at,
      },
      versions: await Promise.all(versions.map(async (v) => ({
        version: v.version, title: v.title, content: v.content, changeNote: v.change_note, status: v.status as VersionStatus,
        publishedAt: v.published_at, ratifiedAt: v.ratified_at, artifactId: v.artifact_id, artifact: v.artifact,
        signers: v.status === 'draft' ? [] : signersOf(v.version),
        ratification: v.status === 'pending' ? await this.#progress(a, v) : null,
      }))),
      focusVersion: focus?.version ?? null,
      you: {
        canManage: await this.#gov.can(m, 'agreement.manage', a.circle_id),
        isSigner: live.includes(m.identityUuid),
        needToSign: focus ? await this.#outstanding(a, focus.version, m.identityUuid) : false,
        /** A signature of yours on the focus version, made or in progress. */
        signature: mySig ? { signedAt: mySig.signed_at, ceremonyId: mySig.ceremony_id } : null,
      },
    };
  }

  // ── drafting and publishing ─────────────────────────────────────────────

  async create(m: AuthedMember, body: {
    circleId?: unknown; kind?: unknown; title?: unknown; content?: unknown; signerScope?: unknown; people?: unknown; threshold?: unknown;
  }) {
    const circleId = typeof body.circleId === 'string' && body.circleId ? body.circleId : null;
    if (circleId && !(await this.#db.query('SELECT 1 FROM app.circles WHERE id = $1 AND archived_at IS NULL', [circleId])).rowCount) {
      throw new IdentityError('No such group.', 404);
    }
    await this.#gov.require(m, 'agreement.manage', circleId);
    const kind = body.kind ?? 'other';
    if (!isAgreementKind(kind)) throw new IdentityError('Unknown kind of agreement.');
    const title = text(body.title, 'title', 200, 1);
    const content = text(body.content, 'content', 100_000, 1);
    const scope = body.signerScope ?? (circleId ? 'group' : 'org');
    if (!SCOPES.has(String(scope))) throw new IdentityError('signerScope must be group, org or people');
    if (scope === 'group' && !circleId) throw new IdentityError('Only a group’s agreement can be signed by “the group”.');
    const id = randomBytes(9).toString('base64url');
    await this.#tx(async (c) => {
      await c.query('INSERT INTO app.agreements (id, circle_id, kind, title, signer_scope, threshold, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7)',
        [id, circleId, kind, title, scope, body.threshold === 'majority' ? 'majority' : 'all', m.identityUuid]);
      await c.query('INSERT INTO app.agreement_versions (agreement_id, version, title, content) VALUES ($1, 1, $2, $3)', [id, title, content]);
      if (scope === 'people') await this.#setNamed(c, id, body.people);
    });
    return this.get(m, id);
  }

  /** Edit the draft version (text, title, note) and who signs. */
  async editDraft(m: AuthedMember, id: string, body: { title?: unknown; content?: unknown; changeNote?: unknown; signerScope?: unknown; people?: unknown; threshold?: unknown }) {
    const a = await this.#manageable(m, id);
    const draft = (await this.#versions(id)).find((v) => v.status === 'draft');
    if (!draft) throw new IdentityError('There is no draft to edit. Start a new version first.', 409);
    await this.#tx(async (c) => {
      await c.query('UPDATE app.agreement_versions SET title = $3, content = $4, change_note = $5 WHERE agreement_id = $1 AND version = $2', [
        id, draft.version,
        body.title === undefined ? draft.title : text(body.title, 'title', 200, 1),
        body.content === undefined ? draft.content : text(body.content, 'content', 100_000, 1),
        body.changeNote === undefined ? draft.change_note : text(body.changeNote, 'changeNote', 1000),
      ]);
      if (body.signerScope !== undefined || body.threshold !== undefined) {
        const scope = body.signerScope ?? a.signer_scope;
        if (!SCOPES.has(String(scope)) || (scope === 'group' && !a.circle_id)) throw new IdentityError('Invalid signer scope.');
        await c.query('UPDATE app.agreements SET signer_scope = $2, threshold = $3, updated_at = now() WHERE id = $1',
          [id, scope, body.threshold === undefined ? a.threshold : body.threshold === 'majority' ? 'majority' : 'all']);
      }
      if (body.people !== undefined) await this.#setNamed(c, id, body.people);
    });
    return this.get(m, id);
  }

  /** Freeze the draft and ask its signers to ratify it. */
  async publish(m: AuthedMember, id: string) {
    const a = await this.#manageable(m, id);
    const versions = await this.#versions(id);
    const draft = versions.find((v) => v.status === 'draft');
    if (!draft) throw new IdentityError('There is no draft to publish.', 409);
    if (versions.some((v) => v.status === 'pending')) throw new IdentityError('Another version is still being signed. Wait for it, or retire the agreement.', 409);
    const ratifiers = await this.#liveSet(a);
    if (!ratifiers.length) throw new IdentityError('Nobody would sign it: add people first.', 409);
    const org = (await this.#db.query('SELECT org_name, vtn_did, vtn_identity_uuid FROM app.instance WHERE id = 1')).rows[0];
    const circle = a.circle_id ? (await this.#db.query('SELECT id, name, vtc_did FROM app.circles WHERE id = $1', [a.circle_id])).rows[0] : null;
    const publishedAt = new Date();
    const artifact = {
      type: 'agreement',
      organization: { name: org.org_name, did: org.vtn_did },
      group: circle ? { id: circle.id, name: circle.name, did: circle.vtc_did } : null,
      agreement: { id: a.id, kind: a.kind },
      version: draft.version,
      title: draft.title,
      content: draft.content,
      changeNote: draft.change_note,
      signers: a.signer_scope,
      publishedAt: publishedAt.toISOString(),
    };
    await this.#db.query(
      `UPDATE app.agreement_versions SET status = 'pending', artifact = $3, artifact_id = $4, published_by = $5, published_at = $6, ratifiers = $7
        WHERE agreement_id = $1 AND version = $2`,
      [id, draft.version, JSON.stringify(artifact), `urn:coactos:${org.vtn_identity_uuid}:agreement:${a.id}:v${draft.version}`, m.identityUuid, publishedAt, ratifiers],
    );
    await this.#db.query('UPDATE app.agreements SET title = $2, updated_at = now() WHERE id = $1', [id, draft.title]);
    await this.#notify(ratifiers, {
      kind: 'agreement.to_sign', title: `Please sign “${draft.title}”${draft.version > 1 ? ` (version ${draft.version})` : ''}`,
      body: 'Read it and sign on your phone.', link: `agreement/${id}`, actor: m.identityUuid,
    });
    return this.get(m, id);
  }

  /** Start a new draft from the latest published version. */
  async newVersion(m: AuthedMember, id: string) {
    await this.#manageable(m, id);
    const versions = await this.#versions(id);
    if (versions.some((v) => v.status === 'draft')) throw new IdentityError('There is already a draft.', 409);
    const base = versions[versions.length - 1];
    await this.#db.query('INSERT INTO app.agreement_versions (agreement_id, version, title, content) VALUES ($1, $2, $3, $4)',
      [id, base.version + 1, base.title, base.content]);
    return this.get(m, id);
  }

  /** Retire the agreement: nothing is in force any more and all its signatures are revoked. */
  async retire(m: AuthedMember, id: string) {
    await this.#manageable(m, id);
    const open = (await this.#db.query('SELECT ceremony_id FROM app.agreement_signatures WHERE agreement_id = $1 AND withdrawn_at IS NULL', [id])).rows;
    for (const s of open) await this.#sig.revoke(s.ceremony_id, 'agreement retired');
    await this.#db.query("UPDATE app.agreement_versions SET status = 'retired' WHERE agreement_id = $1 AND status IN ('pending', 'active')", [id]);
    await this.#db.query("DELETE FROM app.agreement_versions WHERE agreement_id = $1 AND status = 'draft'", [id]);
    await this.#db.query('UPDATE app.agreements SET retired_at = now(), updated_at = now() WHERE id = $1', [id]);
    return this.get(m, id);
  }

  // ── signing ─────────────────────────────────────────────────────────────

  /** Set up this member's signature on the version in focus; returns the ceremony to sign on the phone. */
  async requestSignature(m: AuthedMember, id: string) {
    const a = await this.#visible(m, id);
    if (a.retired_at) throw new IdentityError('This agreement is retired.', 409);
    const focus = this.#focus(await this.#versions(id));
    if (!focus) throw new IdentityError('Nothing to sign yet: the agreement has not been published.', 409);
    const live = await this.#liveSet(a);
    if (!live.includes(m.identityUuid)) throw new IdentityError('You are not one of the people who sign this agreement.', 403);
    const existing = (await this.#db.query(
      `SELECT s.ceremony_id, s.signed_at, c.status FROM app.agreement_signatures s JOIN app.signature_ceremonies c ON c.id = s.ceremony_id
        WHERE s.agreement_id = $1 AND s.version = $2 AND s.identity_uuid = $3 AND s.withdrawn_at IS NULL`, [id, focus.version, m.identityUuid],
    )).rows[0];
    if (existing?.signed_at) throw new IdentityError('You have already signed this version.', 409);
    if (existing?.status === 'open') return { ceremonyId: existing.ceremony_id as string, version: focus.version };
    let ceremonyId = '';
    await this.#tx(async (c) => {
      ceremonyId = await this.#sig.create(c, {
        artifactType: 'agreement',
        artifactId: focus.artifact_id!,
        artifact: focus.artifact,
        subjectId: `${id}:${focus.version}`,
        createdBy: m.identityUuid,
        signers: [{ identityUuid: m.identityUuid, intent: 'assent', communityDid: await signingCommunity(this.#db, m.identityUuid, a.circle_id) }],
      });
      await c.query('INSERT INTO app.agreement_signatures (agreement_id, version, identity_uuid, ceremony_id) VALUES ($1, $2, $3, $4)',
        [id, focus.version, m.identityUuid, ceremonyId]);
    });
    return { ceremonyId, version: focus.version };
  }

  /** Withdraw my signature from the version in focus (it is revoked); I become an outstanding signer again. */
  async withdrawSignature(m: AuthedMember, id: string, body: { reason?: unknown }) {
    await this.#visible(m, id);
    const focus = this.#focus(await this.#versions(id));
    const s = focus ? (await this.#db.query(
      'SELECT ceremony_id FROM app.agreement_signatures WHERE agreement_id = $1 AND version = $2 AND identity_uuid = $3 AND signed_at IS NOT NULL AND withdrawn_at IS NULL',
      [id, focus.version, m.identityUuid],
    )).rows[0] : undefined;
    if (!s) throw new IdentityError('You have no signature on this agreement to withdraw.', 409);
    const reason = text(body.reason, 'reason', 1000) || 'signature withdrawn';
    await this.#sig.revoke(s.ceremony_id, reason);
    await this.#db.query('UPDATE app.agreement_signatures SET withdrawn_at = now(), withdraw_reason = $3 WHERE ceremony_id = $1 AND identity_uuid = $2',
      [s.ceremony_id, m.identityUuid, reason]);
    return this.get(m, id);
  }

  /** Someone left a group: its pending agreement versions may now be ratified by those who remain. */
  async recheckGroup(circleId: string) {
    const pending = (await this.#db.query(
      `SELECT v.agreement_id, v.version FROM app.agreement_versions v JOIN app.agreements a ON a.id = v.agreement_id
        WHERE a.circle_id = $1 AND v.status = 'pending'`, [circleId],
    )).rows;
    for (const p of pending) await this.#maybeRatify(p.agreement_id, p.version);
  }

  /** Someone left the organization: agreements it was waiting for them to sign may now be in force. */
  async recheckAll() {
    const pending = (await this.#db.query("SELECT agreement_id, version FROM app.agreement_versions WHERE status = 'pending'")).rows;
    for (const p of pending) await this.#maybeRatify(p.agreement_id, p.version);
  }

  // ── helpers ─────────────────────────────────────────────────────────────

  /** Ratify a pending version once enough of its (remaining) ratifiers have signed. */
  async #maybeRatify(id: string, version: number) {
    const a = await this.#row(id);
    const v = (await this.#versions(id)).find((x) => x.version === version);
    if (!v || v.status !== 'pending') return;
    const p = await this.#progress(a, v);
    if (!p.ratified) return;
    await this.#tx(async (c) => {
      await c.query("UPDATE app.agreement_versions SET status = 'superseded' WHERE agreement_id = $1 AND status = 'active'", [id]);
      await c.query("UPDATE app.agreement_versions SET status = 'active', ratified_at = now() WHERE agreement_id = $1 AND version = $2", [id, version]);
      await c.query('UPDATE app.agreements SET updated_at = now() WHERE id = $1', [id]);
    });
    await this.#notify(await this.#liveSet(a), { kind: 'agreement.in_force', title: `“${v.title}” is now in force`, link: `agreement/${id}` });
  }

  /** Someone new is now a signer (joined a group, or the organization): ask them to sign what is in force there. */
  async notifyNewSigner(identityUuid: string, circleId: string | null) {
    const rows = (await this.#db.query(
      circleId
        ? "SELECT * FROM app.agreements WHERE circle_id = $1 AND signer_scope = 'group' AND retired_at IS NULL"
        : "SELECT * FROM app.agreements WHERE signer_scope = 'org' AND retired_at IS NULL",
      circleId ? [circleId] : [],
    )).rows;
    for (const a of rows) {
      const focus = this.#focus(await this.#versions(a.id));
      if (focus && await this.#outstanding(a, focus.version, identityUuid)) {
        await this.#notify([identityUuid], { kind: 'agreement.to_sign', title: `Please sign “${focus.title}”`, body: 'It applies to you as a new member.', link: `agreement/${a.id}` });
      }
    }
  }

  async #progress(a: Record<string, any>, v: { version: number; ratifiers: string[] }) {
    const live = new Set(await this.#liveSet(a));
    const required = v.ratifiers.filter((u) => live.has(u)); // leavers drop off
    const signed = (await this.#db.query(
      'SELECT identity_uuid FROM app.agreement_signatures WHERE agreement_id = $1 AND version = $2 AND signed_at IS NOT NULL AND withdrawn_at IS NULL',
      [a.id, v.version],
    )).rows.map((r) => r.identity_uuid as string).filter((u) => required.includes(u));
    const needed = a.threshold === 'majority' ? Math.floor(required.length / 2) + 1 : required.length;
    return { required: required.length, signed: signed.length, needed, ratified: required.length > 0 && signed.length >= needed };
  }

  async #outstanding(a: Record<string, any>, version: number, identityUuid: string) {
    if (a.retired_at) return false;
    if (!(await this.#liveSet(a)).includes(identityUuid)) return false;
    const r = await this.#db.query(
      'SELECT 1 FROM app.agreement_signatures WHERE agreement_id = $1 AND version = $2 AND identity_uuid = $3 AND signed_at IS NOT NULL AND withdrawn_at IS NULL',
      [a.id, version, identityUuid],
    );
    return !r.rowCount;
  }

  /** Who signs now: the group's members, the whole organization, or the named people (still members). */
  async #liveSet(a: Record<string, any>): Promise<string[]> {
    const q = a.signer_scope === 'group'
      ? this.#db.query(`SELECT cm.identity_uuid FROM app.circle_members cm WHERE cm.circle_id = $1 AND ${isPerson('cm.identity_uuid')}`, [a.circle_id])
      : a.signer_scope === 'people'
        ? this.#db.query('SELECT n.identity_uuid FROM app.agreement_named_signers n JOIN app.members m USING (identity_uuid) WHERE n.agreement_id = $1 AND m.kind = \'human\'', [a.id])
        : this.#db.query("SELECT identity_uuid FROM app.members WHERE kind = 'human'");
    return (await q).rows.map((r) => r.identity_uuid as string);
  }

  /** The version people sign now: one being ratified, else the one in force. */
  #focus(versions: Array<Record<string, any>>) {
    return versions.find((v) => v.status === 'pending') ?? versions.find((v) => v.status === 'active') ?? null;
  }

  async #versions(id: string) {
    return (await this.#db.query('SELECT * FROM app.agreement_versions WHERE agreement_id = $1 ORDER BY version', [id])).rows as Array<{
      version: number; title: string; content: string; change_note: string; status: VersionStatus; artifact: unknown; artifact_id: string | null;
      published_at: Date | null; ratified_at: Date | null; ratifiers: string[];
    } & Record<string, any>>;
  }

  async #setNamed(c: DbClient, id: string, people: unknown) {
    if (!Array.isArray(people) || people.some((p) => typeof p !== 'string')) throw new IdentityError('people must be a list of member DIDs');
    const r = await c.query("SELECT identity_uuid FROM app.members WHERE did = ANY($1) AND kind = 'human'", [people]);
    if (r.rowCount !== new Set(people).size) throw new IdentityError('Everyone who signs must be a person in this organization.', 404);
    await c.query('DELETE FROM app.agreement_named_signers WHERE agreement_id = $1', [id]);
    for (const x of r.rows) await c.query('INSERT INTO app.agreement_named_signers (agreement_id, identity_uuid) VALUES ($1, $2)', [id, x.identity_uuid]);
  }

  /** The agreement, if the member may open it: through its group, or as one of its signers. */
  async #visible(m: AuthedMember, id: string) {
    const a = await this.#row(id);
    if (!a.circle_id || await canAccessCircle(this.#db, m, a.circle_id)) return a;
    const named = await this.#db.query(`SELECT 1 FROM app.agreements a WHERE a.id = $2 AND ${SIGNER_SQL}`, [m.identityUuid, id]);
    if (!named.rowCount) throw new IdentityError('You are not a member of this group.', 403);
    return a;
  }

  async #row(id: string) {
    const r = await this.#db.query('SELECT * FROM app.agreements WHERE id = $1', [id]);
    if (!r.rowCount) throw new IdentityError('No such agreement.', 404);
    return r.rows[0];
  }

  async #manageable(m: AuthedMember, id: string) {
    const a = await this.#row(id);
    if (a.retired_at) throw new IdentityError('This agreement is retired.', 409);
    await this.#gov.require(m, 'agreement.manage', a.circle_id);
    return a;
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

function text(v: unknown, field: string, max: number, min = 0): string {
  const s = typeof v === 'string' ? v.trim() : v === undefined ? '' : null;
  if (s === null || s.length < min || s.length > max) throw new IdentityError(`${field} must be ${min}–${max} characters.`);
  return s;
}
