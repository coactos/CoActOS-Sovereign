/** An AI agent the person runs with their own AI tool. Its keys come from the person's identity, so this phone can act for it whenever it has to sign. */
import type { AgentClient, AgentView } from '@coactos/client-core';
import { ownAgent } from './device';
import type { OrgSession } from './session';

/** Make the agent's identity and ask to join with it. Returns its id here; the person signs for it next. */
export async function makeOwnAgent(session: OrgSession, name: string, about: string): Promise<string> {
  const label = Array.from(globalThis.crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
  const agent = await ownAgent(label);
  const { link } = await session.api.createAgentLink(await session.token());
  await agent.connect(link, name, about, label);
  const did = await agent.did();
  const found = (await session.api.agents(await session.token())).agents.find((a) => a.did === did);
  if (!found) throw new Error('The agent was made, but it does not show yet. Look under AI agents in a moment.');
  return found.id;
}

/** This phone as the agent. Null: another program holds its keys. Fails when the keys are the person's but not on this phone. */
export async function asAgent(a: Pick<AgentView, 'did' | 'keys'>): Promise<AgentClient | null> {
  return a.keys ? ownAgent(a.keys.label, { did: a.did, log: a.keys.log }) : null;
}
