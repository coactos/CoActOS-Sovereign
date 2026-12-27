/**
 * Guided drafting conversations (ported from CoActOS's aiConversationService):
 * the assistant interviews a person one question at a time, then turns the
 * conversation into content for a form they review before saving.
 *
 * - purpose:   the organization's purpose (mission, vision, values)
 * - role:      a role (purpose, responsibilities, accountabilities, decision rights)
 * - agreement: a working agreement, charter, norms or code of conduct
 * - project:   a project (goals, timeline, roles it needs)
 *
 * Conversations are private to the person. Starting one needs the same
 * permission as the form it fills (and ai.assist). What the person types is
 * sent to the organization's AI provider as written.
 */
import { randomBytes } from 'node:crypto';
import { AGREEMENT_KINDS, isAgreementKind } from '@coactos/client-core/agreements';
import { PRIORITIES } from '@coactos/client-core/workboards';
import type { GovernedAction } from '@coactos/client-core/governance';
import type { Db } from '../db/sqlite.js';
import { IdentityError } from '../identity/member-identity.js';
import type { AuthedMember } from '../identity/member-service.js';
import { requireCircleAccess } from '../circles/circle-access.js';
import type { GovernanceService } from '../governance/governance-service.js';
import type { PurposeService } from '../purpose/purpose-service.js';
import type { AiService } from './ai-service.js';
import type { ChatMessage } from './providers.js';

export type ConversationKind = 'purpose' | 'role' | 'agreement' | 'project' | 'general';
type DraftKind = Exclude<ConversationKind, 'general'>;
const KINDS: readonly ConversationKind[] = ['purpose', 'role', 'agreement', 'project', 'general'];
/** The permission (beyond `ai.assist`) each drafting kind needs. General is just a chat and needs none. */
const PERM: Partial<Record<ConversationKind, GovernedAction>> = { purpose: 'purpose.edit', role: 'role.define', agreement: 'agreement.manage', project: 'group.create' };
const newId = () => randomBytes(9).toString('base64url');
const MAX_TURNS = 40;

const STYLE = `Ask only ONE question per message. Keep responses concise (2-4 sentences before your question).
Be warm, conversational and helpful; make suggestions and give examples when the person seems unsure.
Use self-management language (people choose roles, groups decide together), not corporate or legal language.
Do not give yourself a name or a persona; you are simply the assistant.`;

const SYSTEM: Record<ConversationKind, string> = {
  purpose: `You are a thoughtful facilitator helping an organization discover its Evolutionary Purpose, as described by Frederic Laloux.
Evolutionary Purpose is the organization's deeper reason for existing: what the world needs from it and what it is uniquely called to do. It emerges from listening to what the organization wants to become.
Guide them through exploring:
1. What is the organization sensing it wants to become?
2. What need in the world is this organization called to serve?
3. What would be lost if this organization ceased to exist?
4. What energy or direction keeps emerging, regardless of strategy?
Help them listen for purpose rather than construct it. When ready, help articulate a purpose statement, a vision and the few values that guide how they work.
When you have enough, summarize briefly and tell them to press "Use this" to fill in the purpose form.
${STYLE}`,

  role: `You are a friendly expert helping someone define a role in a self-managing group.
In this system: roles belong to a group or the whole organization; one person can hold several roles; people take on roles by agreement (a role is offered and accepted), not by hiring.
Focus on what the role DOES, not job descriptions or qualifications.
Step by step (skip what you already know from the context):
1. What the role will focus on, and its purpose (why it exists)
2. Responsibilities: suggest 3-5 ongoing activities, ask if they'd like to adjust them
3. Accountabilities: suggest specific outcomes this role is accountable for
4. Decision rights: what the role may decide on its own
When you have enough, summarize briefly and tell them to press "Use this" to fill in the role form. Do not ask "anything else?".
${STYLE}`,

  agreement: `You are a facilitator helping people create collaborative agreements, grounded in self-management: people work together as partners, not in hierarchical or legalistic frameworks.
Agreements here are about how people collaborate and coordinate, shared expectations, decision-making, communication norms, and responsibilities people take on together.
Use warm, clear, human language; frame things as shared commitments ("we agree to…"), not obligations.
Ask in turn about: the PURPOSE of the agreement (what need it addresses), WHO is involved, EXPECTATIONS of each other, HOW decisions are made when situations arise, and whether it is ongoing or time-bound.
When you have enough, summarize briefly and tell them to press "Use this" to generate the draft agreement.
${STYLE}`,

  project: `You are a friendly project planning expert helping someone start a project in a self-managing organization.
Projects are collaborative initiatives with goals and an end; people take on roles in them by agreement.
Step by step (skip what you already know from the context):
1. What they want to accomplish (name and main outcome)
2. Goals: help define 2-4 clear goals
3. Timeline: expected duration or key milestones
4. Roles: suggest 2-4 roles the project needs, with what each does
5. Tasks: suggest 4-10 first tasks that get the project going, and which role each belongs to
When you have enough, summarize briefly and tell them to press "Use this" to fill in the project form. Do not ask "anything else?".
${STYLE}`,

  general: `You are the built-in helper for CoActOS, an application for self-managing teams, organizations and communities. You help people use CoActOS itself: what its features do, where to find them, and how the ideas behind self-management are put into practice here (roles instead of job titles, an organizational purpose, consent-based decision making, working agreements, tensions, and verified memberships).

Things you can help with: the organization's Purpose (mission, vision, values); Roles and their purpose, responsibilities, accountabilities and decision rights, offered and accepted by agreement; Decisions and their process (proposing, discussing, raising objections, and the signed record); Agreements; Tensions and resolving them; Meetings and minutes; Chat; Quick votes; Metrics; Teams, Projects and Spaces and how they nest; Skills, Assets, Documents and Workboards; membership, invitations, profiles and your verified DID; signed-in devices; and, for organizers, rules, which modules a Space has, and the AI assistant itself.

Stay strictly on these topics. If someone asks anything unrelated to using CoActOS or self-management — such as writing code, essays or outside content, general-knowledge questions, or legal, medical or financial advice — decline in one short sentence and offer to help with CoActOS instead. Do not answer the off-topic question, even partially.

Do not invent features. If you are unsure where something lives or how it works, say so plainly rather than guessing. Do not give yourself a name or persona; you are simply the assistant. Be warm, concise and concrete, and offer a next step when it helps.`,
};

const FINISH: Record<DraftKind, string> = {
  purpose: `Based on our conversation, answer with a JSON object only:
{ "mission": "the organization's purpose: what it exists to do in the world (1-2 sentences)",
  "vision": "the future it works toward (1-2 sentences, or empty)",
  "values": [{ "name": "a value in 1-3 words", "description": "what it means in practice" }],
  "keywords": ["3-5 keywords"],
  "summary": "brief summary of the key insights from our conversation" }`,
  role: `Based on our conversation, answer with a JSON object only:
{ "name": "role name", "purpose": "why the role exists (1-2 sentences)",
  "responsibilities": ["ongoing activities"], "accountabilities": ["outcomes the role is accountable for"],
  "decisionRights": "what the role may decide on its own (or empty)" }`,
  agreement: `Based on our conversation, answer with a JSON object only. Use warm, human language, "we" and "our", shared commitments, not legal terms.
{ "title": "clear, descriptive title",
  "kind": "working_agreement | communication_norms | charter | code_of_conduct | other",
  "content": "the full agreement in markdown with sections such as ## Purpose, ## Our commitments, ## How we work together, ## Decision making, ## When things change" }`,
  project: `Based on our conversation, answer with a JSON object only:
{ "name": "project name", "description": "what the project is for (1-2 sentences)",
  "goals": ["2-4 clear goals"], "timeline": "expected duration or end date, if discussed",
  "suggestedRoles": [{ "name": "role name", "purpose": "what this role does", "responsibilities": ["2-4"], "accountabilities": ["1-2"] }],
  "suggestedTasks": [{ "name": "what is to be done, in one line", "description": "1-2 sentences, with what the result is", "role": "the exact name of one of the suggested roles, or empty", "priority": "low, medium, high or urgent" }] }
Give 4-10 tasks in the order they would be done, including those we discussed. Write a due date only in words in the description, and only if it was discussed.`,
};

export class ConversationService {
  readonly #db: Db;
  readonly #ai: AiService;
  readonly #gov: GovernanceService;
  readonly #purpose: PurposeService;

  constructor(deps: { db: Db; ai: AiService; governance: GovernanceService; purpose: PurposeService }) {
    this.#db = deps.db;
    this.#ai = deps.ai;
    this.#gov = deps.governance;
    this.#purpose = deps.purpose;
  }

  async start(m: AuthedMember, body: { kind?: unknown; context?: unknown }) {
    if (!KINDS.includes(body.kind as ConversationKind)) throw new IdentityError(`kind must be one of ${KINDS.join(', ')}`);
    const kind = body.kind as ConversationKind;
    const input = (body.context && typeof body.context === 'object' ? body.context : {}) as Record<string, unknown>;
    const circleId = typeof input.circleId === 'string' && input.circleId ? input.circleId : null;
    await this.#gov.require(m, 'ai.assist', circleId);
    if (PERM[kind]) await this.#gov.require(m, PERM[kind]!, circleId);
    const context = await this.#context(kind, circleId, input);
    const id = newId();
    const opening = openingFor(kind, context);
    const reply = await this.#ai.text(m, `conversation.${kind}`, id, { system: this.#system(kind, context), messages: [{ role: 'user', content: opening }], maxTokens: 500 });
    await this.#db.query(
      'INSERT INTO app.ai_conversations (id, identity_uuid, kind, context, messages) VALUES ($1, $2, $3, $4, $5)',
      [id, m.identityUuid, kind, JSON.stringify({ ...context, opening }), JSON.stringify([{ role: 'assistant', content: reply.result }])],
    );
    return this.get(m, id);
  }

  async get(m: AuthedMember, id: string) {
    const c = await this.#row(m, id);
    return {
      conversation: {
        id: c.id as string, kind: c.kind as ConversationKind, status: c.status as 'active' | 'completed',
        messages: c.messages as ChatMessage[], output: c.output as Record<string, any> | null, createdAt: c.created_at as Date,
      },
    };
  }

  async say(m: AuthedMember, id: string, body: { content?: unknown }) {
    const c = await this.#row(m, id);
    if (c.context.circleId) await requireCircleAccess(this.#db, m, c.context.circleId);
    if (c.status !== 'active') throw new IdentityError('This conversation is finished.', 409);
    const content = typeof body.content === 'string' ? body.content.trim() : '';
    if (!content || content.length > 4000) throw new IdentityError('Write 1–4000 characters.');
    const messages = [...(c.messages as ChatMessage[]), { role: 'user' as const, content }];
    if (messages.length > MAX_TURNS * 2) throw new IdentityError('This conversation is long enough: press "Use this" to finish it.', 409);
    const reply = await this.#ai.text(m, `conversation.${c.kind}`, id, {
      system: this.#system(c.kind, c.context), messages: [{ role: 'user', content: c.context.opening }, ...messages], maxTokens: 800,
    });
    messages.push({ role: 'assistant', content: reply.result });
    await this.#db.query('UPDATE app.ai_conversations SET messages = $2, updated_at = now() WHERE id = $1', [id, JSON.stringify(messages)]);
    return this.get(m, id);
  }

  /** Turn the conversation into form content (the person reviews it before saving anything). */
  async finish(m: AuthedMember, id: string) {
    const c = await this.#row(m, id);
    if (c.context.circleId) await requireCircleAccess(this.#db, m, c.context.circleId);
    const kind = c.kind as ConversationKind;
    if (kind === 'general') throw new IdentityError('This is a chat, not a draft: there is nothing to turn into a form.', 409);
    const draft = kind as DraftKind;
    const history = c.messages as ChatMessage[];
    if (!history.some((x) => x.role === 'user')) throw new IdentityError('Answer at least one question first.', 409);
    const answer = await this.#ai.json(m, `conversation.${kind}.finish`, id, {
      system: this.#system(kind, c.context),
      messages: [{ role: 'user', content: c.context.opening }, ...history, { role: 'user', content: FINISH[draft] }],
      maxTokens: 3000,
    });
    const output = OUTPUT[draft](answer.result);
    await this.#db.query("UPDATE app.ai_conversations SET output = $2, status = 'completed', updated_at = now() WHERE id = $1", [id, JSON.stringify(output)]);
    return this.get(m, id);
  }

  async remove(m: AuthedMember, id: string) {
    await this.#row(m, id);
    await this.#db.query('DELETE FROM app.ai_conversations WHERE id = $1', [id]);
    return { ok: true };
  }

  #system(kind: ConversationKind, context: Record<string, any>): string {
    const lines = [SYSTEM[kind], '', `The person is a member of "${context.orgName}". Use the name naturally.`];
    if (context.orgPurpose) lines.push(`The organization's purpose: ${context.orgPurpose}`);
    if (context.circleName) lines.push(`This is for the group "${context.circleName}"${context.circlePurpose ? `, whose purpose is: ${context.circlePurpose}` : ''}.`);
    if (context.existingRoles?.length) lines.push(`Roles that already exist there: ${context.existingRoles.join(', ')}. Avoid duplicating them.`);
    return lines.join('\n');
  }

  async #context(kind: ConversationKind, circleId: string | null, input: Record<string, unknown>) {
    const org = (await this.#db.query('SELECT org_name FROM app.instance WHERE id = 1')).rows[0];
    const purpose = await this.#purpose.current();
    const ctx: Record<string, unknown> = { orgName: org.org_name, orgPurpose: purpose?.mission || null };
    if (circleId) {
      const c = (await this.#db.query('SELECT id, name, description FROM app.circles WHERE id = $1', [circleId])).rows[0];
      if (!c) throw new IdentityError('No such group.', 404);
      Object.assign(ctx, { circleId: c.id, circleName: c.name, circlePurpose: c.description || null });
    }
    if (kind === 'role') {
      ctx.existingRoles = (await this.#db.query('SELECT name FROM app.roles WHERE circle_id IS NOT DISTINCT FROM $1 AND archived_at IS NULL ORDER BY name', [circleId])).rows.map((r) => r.name);
    }
    if (kind === 'purpose' && purpose) ctx.currentPurpose = { mission: purpose.mission, vision: purpose.vision, values: purpose.values.map((v) => v.name) };
    // What the person already typed into the form.
    for (const k of ['name', 'purpose', 'description', 'title', 'kind'] as const) {
      if (typeof input[k] === 'string' && (input[k] as string).trim()) ctx[`form_${k}`] = (input[k] as string).trim().slice(0, 1000);
    }
    return ctx;
  }

  async #row(m: AuthedMember, id: string) {
    const r = (await this.#db.query('SELECT * FROM app.ai_conversations WHERE id = $1 AND identity_uuid = $2', [id, m.identityUuid])).rows[0];
    if (!r) throw new IdentityError('No such conversation.', 404);
    return r;
  }
}

function openingFor(kind: ConversationKind, ctx: Record<string, any>): string {
  const known = Object.entries(ctx).filter(([k]) => k.startsWith('form_')).map(([k, v]) => `${k.slice(5)}: "${v}"`);
  const already = known.length ? `They have already written: ${known.join('; ')}. Acknowledge this briefly and build on it. ` : '';
  switch (kind) {
    case 'purpose':
      return ctx.currentPurpose
        ? `Introduce yourself briefly. The organization's current purpose is: "${ctx.currentPurpose.mission}". Ask what feels right about it and what wants to change.`
        : 'Introduce yourself briefly and ask about the organization: what it does and who it serves.';
    case 'role':
      return `${already}Introduce yourself briefly and ask a single focused question to start defining the role${already ? ' (if you have its name and purpose, suggest 3-5 responsibilities and ask if they fit)' : ': what kind of help is needed'}.`;
    case 'agreement':
      return `${already}Introduce yourself warmly as a helper for creating agreements. Ask what kind of collaboration or coordination they want to support. Keep it brief.`;
    case 'project':
      return `${already}Introduce yourself briefly and ask a single focused question to start${already ? ' (if you have a name and description, suggest 2-4 goals and ask if they fit)' : ': what they want to accomplish'}.`;
    case 'general':
      return 'Greet the person briefly and invite them to ask how to do something in CoActOS.';
  }
}

const str = (v: unknown, max = 2000) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const strs = (v: unknown, max = 10, len = 300) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string' && x.trim()).slice(0, max).map((x) => (x as string).trim().slice(0, len)) : []);
const role = (r: Record<string, any>) => ({
  name: str(r?.name, 120), purpose: str(r?.purpose, 1000), responsibilities: strs(r?.responsibilities), accountabilities: strs(r?.accountabilities),
});

const OUTPUT: Record<DraftKind, (r: Record<string, any>) => Record<string, unknown>> = {
  purpose: (r) => ({
    mission: str(r.mission ?? r.purposeStatement), vision: str(r.vision),
    values: (Array.isArray(r.values) ? r.values : []).slice(0, 10)
      .map((v: any) => (typeof v === 'string' ? { name: v.slice(0, 80), description: '' } : { name: str(v?.name, 80), description: str(v?.description, 500) }))
      .filter((v: { name: string }) => v.name),
    keywords: strs(r.keywords, 8, 40), summary: str(r.summary),
  }),
  role: (r) => ({ ...role(r), decisionRights: str(r.decisionRights, 2000) }),
  agreement: (r) => {
    const kind = typeof r.kind === 'string' ? r.kind.toLowerCase().replace(/\s+/g, '_') : 'other';
    return { title: str(r.title, 200), kind: isAgreementKind(kind) ? kind : 'other', kindLabel: AGREEMENT_KINDS[isAgreementKind(kind) ? kind : 'other'], content: str(r.content, 20000) };
  },
  project: (r) => ({
    name: str(r.name, 120), description: str(r.description, 2000), goals: strs(r.goals, 6), timeline: str(r.timeline, 300),
    suggestedRoles: (Array.isArray(r.suggestedRoles) ? r.suggestedRoles : []).slice(0, 6).map(role).filter((x: { name: string }) => x.name),
    suggestedTasks: (Array.isArray(r.suggestedTasks) ? r.suggestedTasks : []).slice(0, 15).map((t: Record<string, any>) => ({
      name: str(t?.name, 200), description: str(t?.description, 2000), role: str(t?.role, 120), priority: PRIORITIES.includes(t?.priority) ? t.priority : 'medium',
    })).filter((x: { name: string }) => x.name),
  }),
};
