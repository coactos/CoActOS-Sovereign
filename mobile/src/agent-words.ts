/** How the app says where an AI agent stands. */
import type { AgentAction, AgentState, AgentUse } from '@coactos/client-core';

export const AGENT_STATE: Record<AgentState, { label: string; tone: 'muted' | 'ok' | 'danger' | 'warm' }> = {
  waiting: { label: 'Waiting for its sponsor', tone: 'warm' },
  active: { label: 'Active', tone: 'ok' },
  paused: { label: 'Paused', tone: 'warm' },
  unsponsored: { label: 'Needs a sponsor', tone: 'danger' },
  ended: { label: 'Ended', tone: 'muted' },
};

const DAY = 86_400_000;
/** The last days of a sponsorship, when signing again is worth pointing out. */
export const endsSoon = (validUntil: string | null, now = Date.now()): boolean => validUntil !== null && Date.parse(validUntil) - now <= 14 * DAY;

export const longDate = (d: string): string => new Date(d).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' });

/** A person's or agent's name, saying so when it is an AI agent. */
export const nameOf = (p: { displayName: string; agent?: boolean }): string => (p.agent ? `${p.displayName} (AI agent)` : p.displayName);

const dollars = (cents: number): string => `$${(cents / 100).toFixed(2)}`;
/** "$1.20 of $10.00 in December, over 9 runs", and what to know when it has stopped. */
export function useWords(u: AgentUse): { line: string; note: string | null } {
  const month = new Date(`${u.month}-15T12:00:00`).toLocaleDateString(undefined, { month: 'long' });
  return {
    line: `${dollars(u.spentCents)} of ${dollars(u.limitCents)} in ${month}, over ${u.runs} run${u.runs === 1 ? '' : 's'}`,
    note: u.state === 'resting' ? 'It has used its allowance, so it starts no new work until next month.' : u.state === 'trouble' ? 'Its last attempts to work failed. Whoever runs it can see why.' : null,
  };
}

const DID: Record<string, string> = {
  update_task: 'Updated a task', comment_on_task: 'Commented on a task', draft_document: 'Drafted a document', revise_document: 'Revised its document',
  raise_tension: 'Raised a tension', propose_decision: 'Proposed a decision', comment_on_decision: 'Commented on a decision', object_to_decision: 'Objected to a decision',
  withdraw_objection: 'Withdrew an objection', request_spending: 'Asked to spend', withdraw_request: 'Withdrew a request',
};
const TRIED: Record<string, string> = {
  update_task: 'update a task', comment_on_task: 'comment on a task', draft_document: 'draft a document', revise_document: 'revise a document',
  raise_tension: 'raise a tension', propose_decision: 'propose a decision', comment_on_decision: 'comment on a decision', object_to_decision: 'object to a decision',
  withdraw_objection: 'withdraw an objection', request_spending: 'ask to spend', withdraw_request: 'withdraw a request',
};
/** What an agent did, in a few words. */
export function actionWords(a: Pick<AgentAction, 'tool' | 'outcome'>): string {
  if (a.outcome === 'refused') return `Tried to ${TRIED[a.tool] ?? `use “${a.tool}”`} and was refused`;
  if (a.outcome === 'waiting' && a.tool === 'update_task') return 'Asked to finish a task';
  return `${DID[a.tool] ?? a.tool}${a.outcome === 'working' ? ' (did not finish)' : ''}`;
}
