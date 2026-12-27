/** How the app says where an AI agent stands. */
import { checkHosting, type AgentAction, type AgentState, type AgentUse, type AgentView, type HostingLimits, type HostingSettings } from '@coactos/client-core';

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

/** What to know before giving an agent a task by name. Null: it starts by itself. */
export function taskNote(a: Pick<AgentView, 'name' | 'state' | 'outside' | 'roles'>): string | null {
  if (a.state === 'ended') return `${a.name} is no longer a member, so it will not do this.`;
  if (a.state !== 'active') return `${a.name} cannot work now (${AGENT_STATE[a.state].label.toLowerCase()}).`;
  if (!a.roles.length) return `${a.name} may hold no role yet. An agent needs one before it can work on tasks.`;
  return a.outside ? `${a.name} runs outside the organization. It usually starts on this only when the person who runs it asks it to.` : null;
}

export const dollars = (cents: number): string => `$${(cents / 100).toFixed(2)}`;
/** "$1.20 of $10.00 in December, over 9 runs", and what to know when it has stopped. */
export function useWords(u: AgentUse): { line: string; note: string | null } {
  const month = new Date(`${u.month}-15T12:00:00`).toLocaleDateString(undefined, { month: 'long' });
  return {
    line: `${dollars(u.spentCents)} of ${dollars(u.limitCents)} in ${month}, over ${u.runs} run${u.runs === 1 ? '' : 's'}`,
    note: u.state === 'resting' ? 'It has no allowance left, so it starts no new work until it has some again.' : u.state === 'trouble' ? 'Its last attempts to work failed. Whoever runs it can see why.' : null,
  };
}

const DID: Record<string, string> = {
  create_task: 'Created a task', add_to_agenda: 'Added to an agenda', update_task: 'Updated a task', comment_on_task: 'Commented on a task', draft_document: 'Drafted a document', revise_document: 'Revised its document',
  raise_tension: 'Raised a tension', propose_decision: 'Proposed a decision', comment_on_decision: 'Commented on a decision', object_to_decision: 'Objected to a decision',
  withdraw_objection: 'Withdrew an objection', request_spending: 'Asked to spend', withdraw_request: 'Withdrew a request',
};
const TRIED: Record<string, string> = {
  create_task: 'create a task', add_to_agenda: 'add to an agenda', update_task: 'update a task', comment_on_task: 'comment on a task', draft_document: 'draft a document', revise_document: 'revise a document',
  raise_tension: 'raise a tension', propose_decision: 'propose a decision', comment_on_decision: 'comment on a decision', object_to_decision: 'object to a decision',
  withdraw_objection: 'withdraw an objection', request_spending: 'ask to spend', withdraw_request: 'withdraw a request',
};
/** What an agent did, in a few words. */
export function actionWords(a: Pick<AgentAction, 'tool' | 'outcome'>): string {
  if (a.outcome === 'refused') return `Tried to ${TRIED[a.tool] ?? `use “${a.tool}”`} and was refused`;
  if (a.outcome === 'waiting' && a.tool === 'update_task') return 'Asked to finish a task';
  return `${DID[a.tool] ?? a.tool}${a.outcome === 'working' ? ' (did not finish)' : ''}`;
}

/** An agent's settings as a person fills them in. `kept`: a schedule the form has no choice for, left as it is. */
export interface HostingForm {
  instructions: string;
  web: 'none' | 'sites' | 'any';
  sites: string;
  when: 'work' | 'weekdays' | 'daily' | 'kept';
  time: string;
  zone: string;
  run: string;
  month: string;
  kept: string | null;
}
const plain = (cents: number): string => (cents / 100).toFixed(2);

export function toForm(s: HostingSettings | null, limits: HostingLimits, here = Intl.DateTimeFormat().resolvedOptions().timeZone): HostingForm {
  const [days, time, zone] = s?.schedule?.split(' ') ?? [];
  return {
    instructions: s?.instructions ?? '',
    web: !s || s.web === 'none' ? 'none' : s.web === 'any' ? 'any' : 'sites', sites: s && s.web !== 'none' && s.web !== 'any' ? s.web.replace(/,/g, ', ') : '',
    when: !days ? 'work' : days === 'daily' || days === 'weekdays' ? days : 'kept', time: time ?? '09:00', zone: zone ?? here, kept: s?.schedule ?? null,
    run: plain(s?.runCents ?? Math.min(50, limits.mostRunCents)), month: plain(s?.monthCents ?? Math.min(500, limits.mostMonthCents)),
  };
}

/** Throws with what is wrong, in words for the person who filled it in. */
export function fromForm(f: HostingForm, limits: HostingLimits): HostingSettings {
  const cents = (text: string) => (/^\d{1,6}([.,]\d{1,2})?$/.test(text.trim()) ? Math.round(Number(text.trim().replace(',', '.')) * 100) : NaN);
  return checkHosting({
    instructions: f.instructions, web: f.web === 'sites' ? f.sites : f.web, runCents: cents(f.run), monthCents: cents(f.month),
    schedule: f.when === 'work' ? null : f.when === 'kept' ? f.kept : `${f.when} ${f.time.trim() || '?'} ${f.zone}`,
  }, limits);
}

/** "Works when it has a task", "Works every weekday at 09:00 too". */
export function scheduleWords(schedule: string | null): string {
  if (!schedule) return 'When it has a task';
  const [days, time] = schedule.split(' ');
  return `When it has a task, and ${days === 'daily' ? 'every day' : days === 'weekdays' ? 'every weekday' : `on ${days.split(',').map((d) => d[0].toUpperCase() + d.slice(1)).join(', ')}`} at ${time}`;
}

export const webWords = (web: string): string => (web === 'none' ? 'No' : web === 'any' ? 'Yes, any site' : `Only ${web.replace(/,/g, ', ')}`);

export type ToolKind = 'claude' | 'chatgpt' | 'code' | 'other';
/** How to connect each AI tool. `paste`: what to copy into it. Their menus change, so these name as little as possible. */
export const TOOL_STEPS: Record<ToolKind, { add: string; paste: (address: string) => string; signIn: string }> = {
  claude: {
    add: 'In Claude, open Customize, then Connectors. Choose Add, then “Add custom connector”, and paste this address:',
    paste: (address) => address,
    signIn: 'Choose Connect in Claude. A page of your organization opens. Type this code there:',
  },
  chatgpt: {
    add: 'In ChatGPT, open Plugins, choose the plus sign, then “Add custom MCP server”, and paste this address:',
    paste: (address) => address,
    signIn: 'Sign in when ChatGPT asks. A page of your organization opens. Type this code there:',
  },
  code: {
    add: 'In a terminal on your computer, run this command:',
    paste: (address) => `claude mcp add --transport http coactos ${address}`,
    signIn: 'Start Claude Code, type /mcp, choose coactos and sign in. A page of your organization opens. Type this code there:',
  },
  other: {
    add: 'In your AI tool, add an MCP server, which some tools call a connector, with this address:',
    paste: (address) => address,
    signIn: 'Sign in when the tool asks. A page of your organization opens. Type this code there:',
  },
};
