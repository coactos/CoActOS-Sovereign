/** AI agents that are members: what the app is told about them. */

import type { AgentHosting } from './agent-hosting.js';

/** The most agents one person answers for at a time. */
export const AGENTS_PER_SPONSOR = 3;

/**
 * `waiting`: its sponsor has not signed yet. `unsponsored`: nobody answers for it now, so it
 * may do nothing until someone does.
 */
export type AgentState = 'waiting' | 'active' | 'paused' | 'unsponsored' | 'ended';

export interface AgentCard {
  id: string;
  about: string;
  state: AgentState;
  /** It runs outside the organization, with its sponsor: not one the organization hired. Absent on servers from before this. */
  outside?: boolean;
  sponsor: { did: string; displayName: string } | null;
}

export interface AgentView<T = string> extends AgentCard {
  did: string;
  name: string;
  /** Compare it with the code shown where the agent runs. */
  code: string;
  createdAt: T;
  endedAt: T | null;
  /** When its sponsor stops answering for it unless they sign again. */
  validUntil: T | null;
  paused: { by: string; as: 'sponsor' | 'admin'; at: T; reason: string } | null;
  /** Its AI use, as told by the program that runs it. Only for its sponsor and organization admins, and null until it has said so. */
  use: AgentUse | null;
  /** When the organization's agent service runs it. Only for its sponsor and organization admins. */
  hosting: AgentHosting | null;
  /** The role it is hired into, until it has accepted it. `ceremonyId`: what the viewer is still to sign to offer it. `error`: why it could not be offered. Only for whoever hired it. */
  hire?: { role: string; ceremonyId: string | null; error: string } | null;
  /** For an agent whose keys come from its sponsor's own identity: what its sponsor's phone needs to use them. Only for that person. */
  keys: { label: string; log: string[] } | null;
  /** The AI tools connected to it, latest first. Only for its sponsor and organization admins. */
  tools: AgentToolConnection<T>[];
  /** The roles it holds that the viewer may see. */
  roles: Array<{ id: string; name: string; circleId: string | null; circleName: string | null }>;
  /** What the viewer is to sign to become (or stay) its sponsor. */
  toSign: string | null;
  can: { pause: boolean; resume: boolean; end: boolean; sponsor: boolean; stepBack: boolean; connect: boolean };
}

/** An AI tool, such as Claude or ChatGPT, that signed in to work as an agent. `name` is what the tool calls itself; `where` is the address it signed in from. */
export interface AgentToolConnection<T = string> { id: string; name: string; where: string; since: T; lastUsedAt: T | null }

/** What to give an AI tool so that it can work as an agent: the address to add there, and the code its page asks for. */
export interface AgentConnectCode<T = string> { address: string; code: string; expiresAt: T }

/** An agent may be connected to this many AI tools at a time. */
export const TOOLS_PER_AGENT = 5;

/**
 * AI use in one calendar month (UTC). `resting`: it has reached its monthly limit and starts
 * nothing until the next month. `trouble`: its last attempts to work failed.
 */
export interface AgentUse {
  month: string;
  spentCents: number;
  limitCents: number;
  runs: number;
  state: 'ok' | 'resting' | 'trouble';
}

/** What an agent is told about itself and its roles. */
export interface AgentSelf<T = string> {
  did: string;
  name: string;
  organization: string;
  sponsor: string;
  validUntil: T;
  roles: Array<{ assignmentId: string; status: 'offered' | 'accepted'; ceremonyId: string | null; name: string; purpose: string; responsibilities: string[]; decisionRights: string; circleName: string | null; offeredBy: string }>;
}

/** Only the people in a list of members: agents do not vote, meet, chat, sign for others or connect. */
export const peopleOnly = <T extends { agent?: unknown }>(members: readonly T[]): T[] => members.filter((m) => !m.agent);

/** "3", or "3, plus 1 AI agent". */
export function countMembers(members: ReadonlyArray<{ agent?: unknown }>): string {
  const people = peopleOnly(members).length;
  const agents = members.length - people;
  return agents ? `${people}, plus ${agents} AI agent${agents === 1 ? '' : 's'}` : String(people);
}

/** An agent may have this many requests, and this many proposals, waiting for people at a time. */
export const WAITING_PER_AGENT = 5;
/** The most an agent may change in 24 hours, over all its roles. */
export const WRITES_PER_DAY = 200;
/** The most tasks an agent may create in 24 hours. */
export const TASKS_PER_DAY = 50;
/** What an agent may propose: only decisions the group makes together. */
export const DECISION_TYPES_FOR_AGENTS = ['consent', 'consensus', 'integrative'] as const;

/** One thing an agent did, asked approval for or was refused. */
export interface AgentAction<T = string> {
  id: number;
  tool: string;
  outcome: 'working' | 'done' | 'waiting' | 'refused';
  at: T;
  /** Who answered for it then. */
  sponsor: string | null;
  /** What it was about, and its page. Empty when it is in a group the viewer cannot open. */
  about: string;
  link: string | null;
  role: string | null;
  circleName: string | null;
}
