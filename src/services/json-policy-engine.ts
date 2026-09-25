/**
 * JsonPolicyEngine — Fork A structured-policy interpreter.
 *
 * Evaluates a `JsonPolicy` document (from `governance.policy_rules`) against a
 * `PolicyQuery` + `PolicyData`. Pure and side-effect-free; the policy document
 * arrives in `PolicyData.policy` (assembled by GovernanceGuard).
 */

import type {
  PolicyEngine,
  PolicyQuery,
  PolicyData,
  PolicyResult,
  JsonPolicy,
  PolicyCondition,
} from './policy-engine.js';
import { defaultPolicy } from './policy-engine.js';

export class JsonPolicyEngine implements PolicyEngine {
  evaluate(query: PolicyQuery, data: PolicyData): PolicyResult {
    const policy: JsonPolicy = data.policy ?? defaultPolicy('vtc');

    const matching = policy.rules.filter((r) => {
      if (r.action !== query.action) return false;
      if (r.kind !== undefined) return r.kind === query.params?.kind;
      return true;
    });

    const matchedRules: string[] = [];
    for (const rule of matching) {
      if (this.evalCondition(rule.allow, query, data)) {
        matchedRules.push(rule.id);
      }
    }

    if (matchedRules.length > 0) {
      return { allowed: true, matchedRules };
    }

    if (policy.default === 'allow') {
      return { allowed: true, reason: 'default allow (no matching rule)' };
    }
    return {
      allowed: false,
      reason: `no matching allow rule for action '${query.action}'`,
    };
  }

  validatePolicy(policy: unknown): PolicyResult {
    if (typeof policy !== 'object' || policy === null || Array.isArray(policy)) {
      return { allowed: false, reason: 'policy must be a JSON object' };
    }
    const p = policy as Record<string, unknown>;
    if (p.engine !== 'json-policy') {
      return { allowed: false, reason: `unsupported engine '${String(p.engine)}' (expected 'json-policy')` };
    }
    if (p.default !== 'allow' && p.default !== 'deny') {
      return { allowed: false, reason: `policy.default must be 'allow' or 'deny' (got '${String(p.default)}')` };
    }
    if (!Array.isArray(p.rules)) {
      return { allowed: false, reason: 'policy.rules must be an array' };
    }
    for (let i = 0; i < p.rules.length; i++) {
      const rule = p.rules[i] as Record<string, unknown>;
      if (typeof rule.id !== 'string' || !rule.id) {
        return { allowed: false, reason: `rule[${i}] missing string id` };
      }
      if (typeof rule.action !== 'string') {
        return { allowed: false, reason: `rule '${rule.id}' missing action` };
      }
      if (rule.allow === undefined) {
        return { allowed: false, reason: `rule '${rule.id}' missing allow condition` };
      }
    }
    return { allowed: true };
  }

  defaultPolicy(kind: 'vtc' | 'vtn'): JsonPolicy {
    return defaultPolicy(kind);
  }

  private evalCondition(cond: PolicyCondition, query: PolicyQuery, data: PolicyData): boolean {
    if (cond.all !== undefined) {
      return cond.all.every((c) => this.evalCondition(c, query, data));
    }
    if (cond.any !== undefined) {
      return cond.any.some((c) => this.evalCondition(c, query, data));
    }
    if (cond.not !== undefined) {
      return !this.evalCondition(cond.not, query, data);
    }
    if (cond.actor_is_admin !== undefined) {
      const isAdmin = data.governance.adminDids.includes(query.actorDid);
      return isAdmin === cond.actor_is_admin;
    }
    if (cond.subject_is_active_member !== undefined) {
      const subjectDid = query.params?.subjectDid as string | undefined;
      const active = data.memberships.some((m) => m.did === subjectDid && m.status === 'active');
      return active === cond.subject_is_active_member;
    }
    if (cond.subject_is_community_member !== undefined) {
      return data.subjectIsCommunityMember === cond.subject_is_community_member;
    }
    return false;
  }
}
