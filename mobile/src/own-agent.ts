/**
 * AI agents the person runs with their own AI tool. Each has one identity, made on this phone from
 * the person's own, and can be brought into any organization that lets them. The list is in the
 * Personal Space; no organization is told where else an agent works.
 */
import type { AgentClient, AgentState, AgentView } from '@coactos/client-core';
import { ownAgent } from './device';
import { ownAgentStore, type OwnAgent } from './personal-space';
import { openOrg, type OrgSession } from './session';

/** Make an agent. It belongs to no organization yet. */
export async function makeOwnAgent(name: string, about: string): Promise<OwnAgent> {
  const label = Array.from(globalThis.crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
  const agent = await ownAgent(label);
  return ownAgentStore.save({ did: await agent.did(), log: await agent.log(), label, name, about });
}

/** Ask to join an organization with it. Returns its id there; the person signs for it next. */
export async function bringTo(session: OrgSession, a: OwnAgent): Promise<string> {
  const agent = await ownAgent(a.label, { did: a.did, log: a.log });
  const { link } = await session.api.createAgentLink(await session.token());
  await agent.connect(link, a.name, a.about, a.label);
  const found = (await session.api.agents(await session.token())).agents.find((x) => x.did === a.did);
  if (!found) throw new Error('It asked to join, but it does not show yet. Look under AI agents there in a moment.');
  return found.id;
}

/** This phone as the agent. Null: another program holds its keys. Fails when the keys are the person's but not on this phone. */
export async function asAgent(a: Pick<AgentView, 'did' | 'keys'>): Promise<AgentClient | null> {
  return a.keys ? ownAgent(a.keys.label, { did: a.did, log: a.keys.log }) : null;
}

/** Keep the agents of one's own that an organization still knows of, such as those made before this list, or after a restore from the words alone. */
export async function keepKnown(agents: AgentView[]): Promise<void> {
  const mine = agents.filter((a) => a.keys);
  if (!mine.length) return;
  const have = new Set((await ownAgentStore.list()).map((a) => a.did));
  for (const a of mine) {
    if (have.has(a.did)) continue;
    // Taken over only if this phone really holds its keys: the organization alone could say anything.
    const known = await asAgent(a).then(() => true, () => false);
    if (known) await ownAgentStore.save({ did: a.did, label: a.keys!.label, log: a.keys!.log, name: a.name, about: a.about });
  }
}

/** How things stand with one organization. `error`: it could not be asked. */
export interface OrgAgents { url: string; orgName: string; canAdd: boolean; error: string | null; agents: Array<{ did: string; id: string; state: AgentState; toSign: string | null; roles: string[] }> }

/** Ask each organization which of the person's agents are there. The list here is brought up to date first. */
export async function lookAround(orgs: Array<{ url: string; orgName: string }>): Promise<{ mine: OwnAgent[]; orgs: OrgAgents[] }> {
  const answers = await Promise.all(orgs.map(async (o) => {
    try {
      const s = await openOrg(o.url);
      return { o, r: await s.api.agents(await s.token()), error: null };
    } catch (e) { return { o, r: null, error: (e as Error).message }; }
  }));
  for (const a of answers) if (a.r) await keepKnown(a.r.agents);
  const mine = await ownAgentStore.list();
  const dids = new Set(mine.map((a) => a.did));
  return {
    mine,
    orgs: answers.map(({ o, r, error }) => ({
      url: o.url, orgName: o.orgName, canAdd: r?.canAdd ?? false, error,
      agents: (r?.agents ?? []).filter((a) => dids.has(a.did) && a.state !== 'ended').map((a) => ({ did: a.did, id: a.id, state: a.state, toSign: a.toSign, roles: a.roles.map((x) => x.name) })),
    })),
  };
}
