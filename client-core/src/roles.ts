/**
 * What a role asks for and what it holds back: the skills it needs, and the
 * acts under it that wait for someone else's approval. Shared by the server,
 * which enforces them, and the app, which explains them.
 */
import type { SkillLevel } from './skills.js';

/** A skill the role needs, and the least level of it (null: any level). */
export interface RequiredSkill { name: string; level: SkillLevel | null }

/** The acts a role can hold back. The server enforces every one listed here. */
export type RoleAction = 'expense' | 'task.complete';

export const ROLE_ACTIONS: ReadonlyArray<{ action: RoleAction; label: string; description: string }> = [
  { action: 'expense', label: 'Recording an expense', description: 'Every expense under this role waits, even one within its spending limit.' },
  { action: 'task.complete', label: 'Finishing a task', description: 'A task given to this role is finished once someone else agrees that it is.' },
];
export const isRoleAction = (v: unknown): v is RoleAction => ROLE_ACTIONS.some((a) => a.action === v);

/** An act under a role that is waiting, or was, for an answer. */
export interface RoleRequest {
  id: string;
  roleId: string;
  roleName: string;
  circleId: string | null;
  action: RoleAction;
  /** `always`: the role holds this act back. `over_limit`: an expense above the role's spending limit. */
  reason: 'always' | 'over_limit';
  status: 'open' | 'approved' | 'refused' | 'withdrawn';
  expense: { amountMinor: number; currency: string; category: string; description: string; occurredOn: string } | null;
  task: { id: string; name: string; circleId: string | null } | null;
  requestedBy: { did: string; displayName: string; agent?: boolean };
  requestedAt: string;
  decidedBy: string | null;
  decidedAt: string | null;
  answer: string;
  /** The viewer asked for it (and may withdraw it), or may answer it. */
  yours: boolean;
  canDecide: boolean;
}

/** What a role has spent in the period its limit counts, and what is left of it. */
export interface RoleSpending { capMinor: number; spentMinor: number; remainingMinor: number; currency: string; from: string | null; to: string | null }
