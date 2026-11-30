/**
 * CoActOS's own rule definitions, registered on **this node's** policy catalog
 * (D-23).
 *
 * A `family='rule'` catalog row IS the rule: the `template` column carries the whole
 * body (`when` / `require` / `decision` / `params`), evaluated at decision time by
 * the stack's engine, and a community applies it through a
 * `community_policy_bindings` row. So defining a CoActOS rule is a **seed**, not a
 * code change — and seeding it on the instance that decides is enough for that
 * deployment. (Upstreaming the same rows is only needed if *other* nodes — a hub, or
 * members' agents showing the rule — must recognise them; see docs/plan.md §14.)
 *
 * Idempotent by construction (`ON CONFLICT (type) DO NOTHING`), so it is applied on
 * every open rather than tracked in a ledger. It deliberately does NOT go through
 * `runMigrations`: that runner belongs to the stack's migration set and checks its
 * own `SCHEMA_VERSION`, so a second set of files would fight it.
 *
 * The pair mirrors the stack's own quorum idiom (`crystallize-quorum-met` /
 * `-short`): one rule decides the satisfied case, and a second, mutually exclusive
 * rule decides the short case with `requireConsent`, so the caller learns *what* is
 * still needed rather than a bare refusal. The threshold is a **binding param**
 * (`min_approvals`), which is exactly what the engine's `valueFact` reads.
 */
import type { DatabaseSync } from 'node:sqlite';

const ENDORSED = 'task:coactos:rule:join-request-endorsed:0.1';
const NEEDS = 'task:coactos:rule:join-request-needs-endorsements:0.1';

const template = (name: string, decision: Record<string, unknown>, op: 'gte' | 'lt'): string => JSON.stringify({
  name,
  kind: 'policy',
  action: 'request_membership',
  when: { action: 'request_membership' },
  require: [{ fact: 'approval_count', op, valueFact: 'min_approvals' }],
  decision,
  // A petition is about a Space, so the rule applies to VTCs.
  roles: ['vtc'],
  // The param MUST be named `min_approvals`, for two reasons found the hard way:
  //   1. `valueFact` has to name a DECLARED fact (the engine refuses an unknown one),
  //      and `min_approvals` is the catalogue's slot for exactly this — "binding-supplied
  //      minimum approvals for a configurable rule".
  //   2. `resolveCommunityRules` merges every bound rule's params into ONE flat fact bag
  //      per community, so the name is a shared namespace. The platform's own `vic-issue`
  //      template also declares `min_approvals` (default 1), so a CoActOS binding must
  //      sort *after* it to win: params are last-writer-wins, and the bindings order is
  //      `(priority IS NULL), priority, rule_type` — hence a positive `priority` on the
  //      binding (see `setBinding`). One knob, consistently applied.
  params: {
    min_approvals: {
      type: 'number',
      default: 3,
      description: 'Distinct members who must endorse a petition to join',
    },
  },
  changeApproval: { scope: 'admins' },
});

export const COACTOS_RULE_CATALOG_SQL = `
-- Enough endorsements: admit the petition (the Space still issues the invitation).
INSERT INTO trust_task_templates (uuid, type, family, version, template, display, recorded_by_node, created_at, updated_at)
VALUES (
  'c0ac7051-0000-4000-8000-000000000001', '${ENDORSED}', 'rule', '0.1',
  '${template('Join request endorsed', { decision: 'allow' }, 'gte')}',
  NULL, 'coactos', 0, 0
) ON CONFLICT (type) DO NOTHING;

-- Not yet: say what is needed, and who must provide it.
INSERT INTO trust_task_templates (uuid, type, family, version, template, display, recorded_by_node, created_at, updated_at)
VALUES (
  'c0ac7051-0000-4000-8000-000000000002', '${NEEDS}', 'rule', '0.1',
  '${template(
    'Join request needs endorsements',
    { decision: 'requireConsent', requireConsent: { approverSet: 'community-members', minApprovalsFromFact: 'min_approvals', excludeRequester: true } },
    'lt',
  )}',
  NULL, 'coactos', 0, 0
) ON CONFLICT (type) DO NOTHING;
`;

/** Register CoActOS's rule definitions on this node's catalog. Safe to run often. */
export function applyCoactosRuleCatalog(db: InstanceType<typeof DatabaseSync>): void {
  db.exec(COACTOS_RULE_CATALOG_SQL);
}
