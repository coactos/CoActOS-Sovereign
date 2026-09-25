/**
 * PolicyEngine — pluggable governance policy evaluation.
 *
 * Fork A: structured JSON policy documents (see docs/03_PolicyEngine-json-plan.md).
 * The engine is pure — it evaluates a policy document against `PolicyData` that
 * `GovernanceGuard` assembles from the database. This keeps it testable and lets
 * an `OpaSidecarPolicyEngine` (Fork C) swap in behind the same interface later.
 *
 * Separation of concerns:
 *   - Signature verification (Ed25519, threshold counting) → GovernanceGuard
 *   - Authorization policy (who can do what)              → PolicyEngine
 */

/** The governance actions a policy can authorize. */
export type PolicyAction =
  | 'issue_credential'
  | 'approve_membership'
  | 'revoke_membership'
  | 'add_admin'
  | 'remove_admin'
  | 'update_governance'
  | 'affiliate_vtc'
  | 'unaffiliate_vtc';

/** The admission request being evaluated. */
export interface PolicyQuery {
  action: PolicyAction;
  communityDid: string;
  actorDid: string;
  params?: Record<string, unknown>;
}

/**
 * A declarative condition tree. Operators:
 *   all  — every sub-condition must pass (AND)
 *   any  — at least one sub-condition must pass (OR)
 *   not  — negate a sub-condition
 * Leaf facts: actor_is_admin, subject_is_active_member, subject_is_community_member
 */
export interface PolicyCondition {
  all?: PolicyCondition[];
  any?: PolicyCondition[];
  not?: PolicyCondition;
  actor_is_admin?: boolean;
  subject_is_active_member?: boolean;
  subject_is_community_member?: boolean;
}

/** A single policy rule. `kind` optionally restricts an action to one credential kind. */
export interface PolicyRule {
  id: string;
  action: PolicyAction;
  kind?: string;
  allow: PolicyCondition;
}

/** The structured policy document stored in `governance.policy_rules`. */
export interface JsonPolicy {
  engine: 'json-policy';
  version: string;
  default: 'allow' | 'deny';
  rules: PolicyRule[];
}

/** The data the engine evaluates against, assembled by GovernanceGuard. */
export interface PolicyData {
  policy: JsonPolicy;
  governance: {
    adminDids: string[];
    thresholdM: number | null;
    thresholdN: number | null;
  };
  memberships: Array<{ did: string; status: string }>;
  subjectIsCommunityMember: boolean;
}

export interface PolicyResult {
  allowed: boolean;
  reason?: string;
  matchedRules?: string[];
}

/** The pluggable policy evaluation contract. */
export interface PolicyEngine {
  evaluate(query: PolicyQuery, data: PolicyData): PolicyResult;
  validatePolicy(policy: unknown): PolicyResult;
  defaultPolicy(kind: 'vtc' | 'vtn'): JsonPolicy;
}

/**
 * The default baseline policy for a newly created community.
 * Encodes: admins may issue/revoke credentials and manage the community;
 * a VMC may not be re-issued to an already-active member.
 *
 * `kind` is currently unused (vtc and vtn share the baseline); VTN-specific
 * child-kind rules are a future extension.
 */
export function defaultPolicy(_kind: 'vtc' | 'vtn'): JsonPolicy {
  return {
    engine: 'json-policy',
    version: '1',
    default: 'deny',
    rules: [
      {
        id: 'vmc-issue',
        action: 'issue_credential',
        kind: 'MembershipCredential',
        allow: {
          all: [
            { actor_is_admin: true },
            { not: { subject_is_active_member: true } },
          ],
        },
      },
      { id: 'vec-issue', action: 'issue_credential', kind: 'EndorsementCredential', allow: { actor_is_admin: true } },
      { id: 'vwc-issue', action: 'issue_credential', kind: 'WitnessCredential', allow: { actor_is_admin: true } },
      { id: 'vic-issue', action: 'issue_credential', kind: 'InvitationCredential', allow: { actor_is_admin: true } },
      { id: 'approve-membership', action: 'approve_membership', allow: { actor_is_admin: true } },
      { id: 'revoke-membership', action: 'revoke_membership', allow: { actor_is_admin: true } },
      { id: 'add-admin', action: 'add_admin', allow: { actor_is_admin: true } },
      { id: 'remove-admin', action: 'remove_admin', allow: { actor_is_admin: true } },
      { id: 'update-governance', action: 'update_governance', allow: { actor_is_admin: true } },
      { id: 'affiliate-vtc', action: 'affiliate_vtc', allow: { actor_is_admin: true } },
      { id: 'unaffiliate-vtc', action: 'unaffiliate_vtc', allow: { actor_is_admin: true } },
    ],
  };
}
