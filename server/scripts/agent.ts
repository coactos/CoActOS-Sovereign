/**
 * Holds one AI agent's identity on this computer and lets it join an organization, until
 * agents have a service of their own to run in.
 *
 *   npm run -s agent -w @coactos/server -- <folder> connect '<coactos://agent?... link>' "Name" "What it does"
 *   npm run -s agent -w @coactos/server -- <folder> status
 *   npm run -s agent -w @coactos/server -- <folder> accept <role name> | decline <role name>
 *   npm run -s agent -w @coactos/server -- <folder> mcp
 *   npm run -s agent -w @coactos/server -- <folder> vault
 *
 * `mcp` is for an AI program, which starts it and talks to it (the Model Context Protocol over
 * standard input and output). It passes each message on to the organization's server, signed in
 * as the agent. The AI program sees the agent's tools and never its keys.
 *
 * `vault` is for an agent that runs in Claude Managed Agents. It keeps a sign-in for the agent
 * door in a vault there and renews it every few minutes for as long as it runs. Each sign-in
 * works for 15 minutes and only at the door; the agent's keys stay in the folder. It uses
 * Anthropic's `ant` program, signed in to the workspace the agent is in.
 *
 * The folder is the agent: whoever has it can act as the agent, so keep it private. Delete it
 * and the identity is gone for good.
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { SqliteDataSource } from '@p2p-trust-stack/core/db/sqlite-data-source.js';
import { EmbeddedVtaLayer, type SecretStore } from '@coactos/vta-core';
import { AgentClient, type McpMessage } from '@coactos/client-core';

const [folder, command, ...rest] = process.argv.slice(2);
if (!folder || !['connect', 'status', 'accept', 'decline', 'mcp', 'vault'].includes(command) || (command === 'connect' && rest.length < 2) || (/^(accept|decline)$/.test(command) && !rest.length)) {
  console.error('usage: agent <folder> connect <link> <name> [what it does] | status | accept <role> | decline <role> | mcp | vault');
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
/** How often a sign-in kept in a vault is renewed. Each one works for 15 minutes. */
const RENEW_MS = 5 * 60_000;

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
    else if (command === 'vault') await keepInVault(agent, instance);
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

/** Keep a working sign-in in a Claude Managed Agents vault until this program is stopped. */
async function keepInVault(agent: AgentClient, instance: string): Promise<void> {
  const url = `${instance}/api/v1/agent/mcp`;
  const kept = place.read();
  const { name } = await agent.me(instance); // also says so at once if the agent is paused or has no sponsor
  if (!kept.vault) {
    kept.vault = ant(['beta:vaults', 'create'], { display_name: `CoActOS: ${name}` });
    place.write(kept);
  }
  const signIn = async () => ({ auth: { type: 'static_bearer', token: await agent.accessToken(instance, true) } });
  const renew = async () => {
    const body = await signIn();
    if (kept.credential) ant(['beta:vaults:credentials', 'update', '--vault-id', kept.vault, '--credential-id', kept.credential], body);
    else {
      kept.credential = ant(['beta:vaults:credentials', 'create', '--vault-id', kept.vault], { display_name: 'CoActOS agent door', auth: { ...body.auth, mcp_server_url: url } });
      place.write(kept);
    }
  };
  await renew();
  console.log(`${name} is signed in. Keep this running while the agent works, and stop it with Control-C.\n\nMCP server address: ${url}\nVault: ${kept.vault}`);
  for (;;) {
    await new Promise((r) => setTimeout(r, RENEW_MS));
    await renew().catch((err) => console.error(`${new Date().toLocaleTimeString()} The sign-in was not renewed: ${(err as Error).message} Trying again in 5 minutes.`));
  }
}

/** Run Anthropic's `ant` and return the id it answers with. The body goes through a private file, so that no sign-in shows in the list of running programs. */
function ant(args: string[], body: unknown): string {
  const own = join(homedir(), '.local', 'bin', 'ant');
  const path = join(dir, 'request.json');
  writeFileSync(path, JSON.stringify(body), { mode: 0o600 });
  const input = openSync(path, 'r');
  try {
    const r = spawnSync(existsSync(own) ? own : 'ant', [...args, '--transform', 'id', '--raw-output'], { stdio: [input, 'pipe', 'pipe'], encoding: 'utf8', timeout: 60_000 });
    if (r.error) throw new Error((r.error as NodeJS.ErrnoException).code === 'ENOENT' ? 'Anthropic’s ant program is not installed.' : r.error.message);
    if (r.status !== 0) throw new Error(`ant could not do that: ${r.stderr.trim().slice(0, 600)}`);
    return r.stdout.trim();
  } finally {
    closeSync(input);
    rmSync(path, { force: true });
  }
}
