/**
 * Holds one AI agent's identity on this computer and lets it join an organization, until
 * agents have a service of their own to run in.
 *
 *   npm run -s agent -w @coactos/server -- <folder> connect '<coactos://agent?... link>' "Name" "What it does"
 *   npm run -s agent -w @coactos/server -- <folder> status
 *   npm run -s agent -w @coactos/server -- <folder> accept <role name> | decline <role name>
 *   npm run -s agent -w @coactos/server -- <folder> mcp
 *
 * `mcp` is for an AI program, which starts it and talks to it (the Model Context Protocol over
 * standard input and output). It passes each message on to the organization's server, signed in
 * as the agent. The AI program sees the agent's tools and never its keys.
 *
 * The folder is the agent: whoever has it can act as the agent, so keep it private. Delete it
 * and the identity is gone for good.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { SqliteDataSource } from '@p2p-trust-stack/core/db/sqlite-data-source.js';
import { EmbeddedVtaLayer, type SecretStore } from '@coactos/vta-core';
import { AgentClient, type McpMessage } from '@coactos/client-core';

const [folder, command, ...rest] = process.argv.slice(2);
if (!folder || !['connect', 'status', 'accept', 'decline', 'mcp'].includes(command) || (command === 'connect' && rest.length < 2) || (/^(accept|decline)$/.test(command) && !rest.length)) {
  console.error('usage: agent <folder> connect <link> <name> [what it does] | status | accept <role> | decline <role> | mcp');
  process.exit(2);
}
const dir = resolve(process.env.INIT_CWD ?? '.', folder); // npm runs scripts from the workspace's own folder
if (command !== 'connect' && !existsSync(join(dir, 'secrets.json'))) {
  console.error(`There is no agent in ${dir}.`);
  process.exit(1);
}
mkdirSync(dir, { recursive: true, mode: 0o700 });
chmodSync(dir, 0o700);

/** A small JSON file only this user can read. */
function jsonFile(name: string) {
  const path = join(dir, name);
  const read = (): Record<string, string> => (existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : {});
  return { read, write: (v: Record<string, string>) => writeFileSync(path, JSON.stringify(v), { mode: 0o600 }) };
}
const secrets = jsonFile('secrets.json');
const store: SecretStore = {
  get: async (k) => secrets.read()[k] ?? null,
  set: async (k, v) => secrets.write({ ...secrets.read(), [k]: v }),
  delete: async (k) => { const { [k]: _, ...others } = secrets.read(); secrets.write(others); },
};
const place = jsonFile('organization.json');

try {
  const vta = await EmbeddedVtaLayer.open(new SqliteDataSource(join(dir, 'trust.db')), store);
  const agent = new AgentClient(vta);
  if (command === 'connect') {
    const [link, name, about = ''] = rest;
    if (!(await vta.getVta())) await vta.createVta(name);
    const r = await agent.connect(link, name, about);
    place.write({ instance: r.instance });
    console.log(`${name} asks to join ${r.orgName}. ${r.sponsor} now has to sign on their phone.\nCheck that the phone shows this code: ${r.code}`);
  } else {
    const { instance } = place.read();
    if (!instance) throw new Error('This agent has not asked to join an organization yet.');
    if (command === 'mcp') await relay(agent, instance);
    else await answer(agent, instance);
  }
} catch (err) {
  console.error((err as Error).message);
  process.exitCode = 1;
}

/** Accept or decline a role if asked to, then say where the agent stands. */
async function answer(agent: AgentClient, instance: string): Promise<void> {
  if (command !== 'status') {
    const wanted = rest.join(' ').toLowerCase();
    const role = (await agent.me(instance)).roles.find((r) => r.status === 'offered' && r.name.toLowerCase() === wanted);
    if (!role) throw new Error('No role of that name is offered to this agent.');
    if (command === 'accept') await agent.acceptRole(instance, role.ceremonyId!);
    else await agent.declineRole(instance, role.assignmentId);
  }
  const me = await agent.me(instance);
  console.log(`${me.name}, an AI agent in ${me.organization}. ${me.sponsor} answers for it until ${new Date(me.validUntil).toLocaleDateString()}.\nCode: ${await agent.code()}`);
  for (const r of me.roles) console.log(`- ${r.name}${r.circleName ? ` (${r.circleName})` : ''}: ${r.status === 'offered' ? `offered by ${r.offeredBy}, not answered yet` : 'holds it'}`);
}

/** One JSON message per line in each direction, until the AI program closes its end. Nothing else may be printed. */
async function relay(agent: AgentClient, instance: string): Promise<void> {
  let version: string | undefined;
  const open = new Set<Promise<void>>();
  const say = (m: unknown) => process.stdout.write(`${JSON.stringify(m)}\n`);
  for await (const line of createInterface({ input: process.stdin })) {
    if (!line.trim()) continue;
    let message: McpMessage;
    try { message = JSON.parse(line); } catch { say({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'That is not JSON.' } }); continue; }
    const one = agent.mcp(instance, message, version).then((a) => {
      if (message.method === 'initialize') version = a?.result?.protocolVersion;
      if (a) say(a);
    });
    if (message.method === 'initialize') await one; // what follows depends on it
    open.add(one);
    void one.finally(() => open.delete(one));
  }
  await Promise.all(open);
}
