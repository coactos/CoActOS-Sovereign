/**
 * The organization's purpose: mission, vision, values and keywords.
 *
 * Every change is kept as a new version (who, why, and optionally the
 * decision that adopted it), so the history can always be read back. Who may
 * change it follows the governance rules (purpose.edit). A group's purpose is
 * its description (group.edit).
 */
import type { Db } from '../db/sqlite.js';
import { IdentityError } from '../identity/member-identity.js';
import type { AuthedMember } from '../identity/member-service.js';
import type { GovernanceService } from '../governance/governance-service.js';
import type { NotificationService } from '../notifications/notification-service.js';

export interface PurposeValue { name: string; description: string }
export interface Purpose { mission: string; vision: string; values: PurposeValue[]; keywords: string[] }

export class PurposeService {
  readonly #db: Db;
  readonly #gov: GovernanceService;
  readonly #notifications: NotificationService;

  constructor(deps: { db: Db; governance: GovernanceService; notifications: NotificationService }) {
    this.#db = deps.db;
    this.#gov = deps.governance;
    this.#notifications = deps.notifications;
  }

  /** The current purpose (null before one is written) for internal use (e.g. the AI assistant). */
  async current(): Promise<(Purpose & { version: number }) | null> {
    const r = (await this.#db.query('SELECT * FROM app.purpose_versions ORDER BY version DESC LIMIT 1')).rows[0];
    return r ? { version: r.version, ...shape(r) } : null;
  }

  async get(m: AuthedMember) {
    const rows = (await this.#db.query(
      `SELECT v.*, p.display_name AS changed_by_name, d.title AS decision_title FROM app.purpose_versions v
         JOIN app.members p ON p.identity_uuid = v.changed_by LEFT JOIN app.decisions d ON d.id = v.decision_id
        ORDER BY v.version DESC`,
    )).rows;
    const history = rows.map((r) => ({
      version: r.version as number, changedBy: r.changed_by_name as string, changeReason: r.change_reason as string,
      decision: r.decision_id ? { id: r.decision_id as string, title: r.decision_title as string } : null, createdAt: r.created_at as Date,
      ...shape(r),
    }));
    return {
      purpose: history[0] ?? null,
      history,
      you: { canEdit: await this.#gov.can(m, 'purpose.edit', null) },
    };
  }

  async update(m: AuthedMember, body: Record<string, unknown>) {
    await this.#gov.require(m, 'purpose.edit', null);
    const current = await this.current();
    const next: Purpose = {
      mission: body.mission === undefined ? current?.mission ?? '' : text(body.mission, 'mission', 2000),
      vision: body.vision === undefined ? current?.vision ?? '' : text(body.vision, 'vision', 2000),
      values: body.values === undefined ? current?.values ?? [] : values(body.values),
      keywords: body.keywords === undefined ? current?.keywords ?? [] : keywords(body.keywords),
    };
    if (!next.mission && !next.vision && !next.values.length) throw new IdentityError('Write at least a mission, a vision or one value.');
    if (current && JSON.stringify(shape({ ...current, purpose_values: current.values })) === JSON.stringify(next)) {
      throw new IdentityError('Nothing changed.', 409);
    }
    const changeReason = body.changeReason === undefined ? '' : text(body.changeReason, 'changeReason', 1000);
    let decisionId: string | null = null;
    if (typeof body.decisionId === 'string' && body.decisionId) {
      const d = (await this.#db.query('SELECT id, status FROM app.decisions WHERE id = $1', [body.decisionId])).rows[0];
      if (!d) throw new IdentityError('No such decision.', 404);
      if (d.status !== 'completed') throw new IdentityError('Only a decided decision can adopt a purpose.', 409);
      decisionId = d.id;
    }
    const version = (current?.version ?? 0) + 1;
    await this.#db.query(
      `INSERT INTO app.purpose_versions (version, mission, vision, purpose_values, keywords, changed_by, change_reason, decision_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [version, next.mission, next.vision, JSON.stringify(next.values), next.keywords, m.identityUuid, changeReason, decisionId],
    );
    const everyone = (await this.#db.query("SELECT identity_uuid FROM app.members WHERE kind = 'human'")).rows.map((r) => r.identity_uuid as string);
    await this.#notifications.notify(everyone, {
      kind: 'purpose.changed', title: version === 1 ? 'The organization’s purpose was written' : 'The organization’s purpose changed',
      body: changeReason || undefined, link: 'purpose', actor: m.identityUuid,
    });
    return this.get(m);
  }
}

function shape(r: Record<string, any>): Purpose {
  return {
    mission: r.mission ?? '', vision: r.vision ?? '',
    values: (r.purpose_values ?? []).map((v: PurposeValue) => ({ name: v.name, description: v.description ?? '' })),
    keywords: r.keywords ?? [],
  };
}

function text(v: unknown, field: string, max: number): string {
  if (typeof v !== 'string') throw new IdentityError(`${field} must be text`);
  const s = v.trim();
  if (s.length > max) throw new IdentityError(`${field} must be at most ${max} characters`);
  return s;
}

function values(v: unknown): PurposeValue[] {
  if (!Array.isArray(v) || v.length > 20) throw new IdentityError('values must be a list of up to 20');
  return v.map((x) => {
    const o = (x ?? {}) as Record<string, unknown>;
    const name = text(o.name ?? '', 'value name', 80);
    if (!name) throw new IdentityError('Every value needs a name.');
    return { name, description: o.description === undefined ? '' : text(o.description, 'value description', 500) };
  });
}

function keywords(v: unknown): string[] {
  if (!Array.isArray(v) || v.length > 20) throw new IdentityError('keywords must be a list of up to 20');
  return [...new Set(v.map((k) => text(k, 'keyword', 40).toLowerCase()).filter(Boolean))];
}
