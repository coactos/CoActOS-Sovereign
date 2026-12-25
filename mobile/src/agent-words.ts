/** How the app says where an AI agent stands. */
import type { AgentState } from '@coactos/client-core';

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
