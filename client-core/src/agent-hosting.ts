/**
 * Agents that an agent service runs for an organization: what a member may set, and what the
 * organization's server and the agent service tell each other. The service asks, every few
 * seconds, and the server answers with every agent it wants run. Nothing calls the service.
 */
import type { NewRole } from './instance-client.js';
import { isTimeZone } from './meetings.js';

export interface HostingSettings {
  /** How it should work, in the words of whoever set it up. */
  instructions: string;
  /** 'none', 'any', or site names with commas between them. */
  web: string;
  /** The most one run, and one calendar month, may cost. */
  runCents: number;
  monthCents: number;
  /** "daily 09:00 Europe/Oslo", "weekdays 09:00 …" or "mon,thu 14:30 …". Null: only when there is work. */
  schedule: string | null;
}

/** The role an agent is hired into: one that exists, or a new one made for it. `circleId` null: the whole organization. */
export type HireRole = { roleId: string } | (Omit<NewRole, 'circleId'> & { circleId: string | null });

/** What whoever runs the agent service allows this organization. */
export interface HostingLimits { slots: number; mostRunCents: number; mostMonthCents: number }

/** An agent that has been asked for and is not there yet. */
export interface HostingOrder {
  id: string;
  name: string;
  about: string;
  state: 'making' | 'failed';
  error: string;
  settings: HostingSettings;
  askedBy: string;
  /** The role it will be offered. */
  role: string | null;
}

/** For members who may add agents. Null when the organization has no agent service. */
export interface HostingInfo extends HostingLimits {
  /** The service was heard from lately. */
  answering: boolean;
  used: number;
  orders: HostingOrder[];
}

/** For an agent's sponsor and organization admins. `pending`: the service has not taken up the last change yet. */
export interface AgentHosting { settings: HostingSettings; limits: HostingLimits; pending: boolean; error: string }

/** What the service says when it asks. */
export interface HostReport {
  limits: HostingLimits;
  /** Every agent it has here. `settings` when they were changed at the service, and for one that was not asked for in the app. */
  has: Array<{ id: string | null; did: string | null; version: number; settings?: HostingSettings }>;
  failed: Array<{ id: string; error: string }>;
}

/** Everything the organization wants of the service. */
export interface HostPlan {
  agents: Array<{
    id: string;
    /** `remove`: it has ended, so its keys can go. */
    want: 'make' | 'keep' | 'remove';
    did: string | null;
    /** The link to join with, for one that is to be made. */
    link: string | null;
    name: string;
    about: string;
    version: number;
    settings: HostingSettings;
  }>;
}

export const LEAST_RUN_CENTS = 5;
export const MOST_INSTRUCTIONS = 8000;
const SITE = /^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/;
const dollars = (cents: number): string => `$${(cents / 100).toFixed(2)}`;
const whole = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0;

/** The settings, tidied. Throws with what is wrong, in words for the person who set them. */
export function checkHosting(raw: unknown, limits: HostingLimits): HostingSettings {
  const s = (raw ?? {}) as Record<string, unknown>;
  const instructions = typeof s.instructions === 'string' ? s.instructions.trim() : '';
  if (instructions.length > MOST_INSTRUCTIONS) throw new Error(`Instructions can have at most ${MOST_INSTRUCTIONS} characters.`);
  let web = typeof s.web === 'string' ? s.web.trim().toLowerCase() : 'none';
  if (web !== 'none' && web !== 'any') {
    const sites = [...new Set(web.split(/[\s,]+/).filter(Boolean))];
    if (!sites.length || sites.length > 20 || sites.some((x) => !SITE.test(x))) throw new Error('Name 1 to 20 websites, such as example.com, with commas between them.');
    web = sites.join(',');
  }
  if (!whole(s.runCents) || !whole(s.monthCents)) throw new Error('The limits must be amounts in dollars, such as 0.50.');
  if (s.runCents < LEAST_RUN_CENTS) throw new Error(`One run needs at least ${dollars(LEAST_RUN_CENTS)}.`);
  if (s.runCents > limits.mostRunCents) throw new Error(`One run can cost at most ${dollars(limits.mostRunCents)} here.`);
  if (s.monthCents > limits.mostMonthCents) throw new Error(`One agent can cost at most ${dollars(limits.mostMonthCents)} a month here.`);
  if (s.monthCents < s.runCents) throw new Error('The limit for a month cannot be lower than the limit for one run.');
  let schedule: string | null = null;
  if (typeof s.schedule === 'string' && s.schedule.trim()) {
    const [days, time, zone, ...more] = s.schedule.trim().split(/\s+/);
    if (more.length || !/^(daily|weekdays|(sun|mon|tue|wed|thu|fri|sat)(,(sun|mon|tue|wed|thu|fri|sat))*)$/i.test(days) || !/^([01]?\d|2[0-3]):[0-5]\d$/.test(time ?? '') || !isTimeZone(zone)) {
      throw new Error('Give the time as hours and minutes, such as 09:00.');
    }
    schedule = `${days.toLowerCase()} ${time} ${zone}`;
  }
  return { instructions, web, runCents: s.runCents, monthCents: s.monthCents, schedule };
}
