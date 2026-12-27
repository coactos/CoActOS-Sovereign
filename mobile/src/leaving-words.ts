/** What ends when someone leaves an organization, said plainly. */
import type { DeparturePreview } from '@coactos/client-core';

const list = (names: string[]) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);
const count = (n: number, one: string, many: string) => (n === 1 ? `1 ${one}` : `${n} ${many}`);

/** One sentence for each thing that ends. `you`: said to the person who is leaving. */
export function whatEnds(p: DeparturePreview, orgName: string, you: boolean): string[] {
  const their = you ? 'your' : 'their';
  const out = [`${you ? 'You' : p.displayName} can no longer open ${orgName}. ${you ? 'Your' : 'Their'} membership, groups and chats there end.`];
  if (p.roles) out.push(`${count(p.roles, 'role', 'roles')} ${p.roles === 1 ? 'becomes' : 'become'} open again.`);
  if (p.endsAgents.length) out.push(`${list(p.endsAgents)}, ${their} own AI ${p.endsAgents.length === 1 ? 'agent, leaves' : 'agents, leave'} too.`);
  if (p.orphansAgents.length) out.push(`${list(p.orphansAgents)} ${p.orphansAgents.length === 1 ? 'pauses' : 'pause'} until someone else answers for ${p.orphansAgents.length === 1 ? 'it' : 'them'}.`);
  const closed = p.closes.length + p.closesHidden;
  if (closed) {
    const which = p.closesHidden ? count(closed, 'group', 'groups') : list(p.closes);
    out.push(`${which} ${closed === 1 ? 'is' : 'are'} archived, because nobody else is in ${closed === 1 ? 'it' : 'them'}.`);
  }
  if (p.renewals) out.push(`${count(p.renewals, 'repeating fee stops', 'repeating fees stop')} renewing.`);
  out.push(`What ${you ? 'you' : 'they'} did stays on record under ${their} name.`);
  if (p.kept) out.push(`${count(p.kept, 'document of your own is', 'documents of your own are')} still kept there. Copy what you need first.`);
  return out;
}

/** The organization says that this person is not a member any more. */
export const isFormer = (error: string | null | undefined): boolean => /no longer a member of this organization/i.test(error ?? '');
