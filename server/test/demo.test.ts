/** The demo organization for app store reviewers: it fills itself, and a visitor is let in, greeted and answered. */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { memoryChatStore } from '@coactos/client-core';
import { deviceWithVta } from '../scripts/device-sim.ts';
import { startInstance } from './helpers.ts';

const root = join(import.meta.dirname, '../..');
const folder = mkdtempSync(join(tmpdir(), 'demo-'));
const inst = await startInstance('demo.example.com', { requestsPerMinute: 6000 });
let said = '';
const run = (...args: string[]) => {
  const p = spawn(process.execPath, ['--no-warnings', '--loader', './test-loader.mjs', 'server/scripts/demo.ts', folder, ...args], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
  for (const s of [p.stdout, p.stderr]) s.on('data', (d) => { said += d; });
  return p;
};
let people: ReturnType<typeof run> | undefined;
after(async () => { people?.kill(); await inst.close(); rmSync(folder, { recursive: true, force: true }); });
async function until<T>(what: string, ask: () => Promise<T | undefined | false>): Promise<T> {
  for (const end = Date.now() + 30_000; Date.now() < end;) { const x = await ask(); if (x) return x; await new Promise((r) => setTimeout(r, 200)); }
  throw new Error(`Never happened: ${what}. The program said: ${said}`);
}
const joinLink = async () => /id="app-link">([^<]+)</.exec(await (await fetch(`${inst.url}/join`)).text())![1].replaceAll('&amp;', '&');

test('it fills an empty organization, and goes on after a restart without doing anything twice', async () => {
  const code = await new Promise((r) => { void inst.setupLink('Tool Library').then((l) => run(l, '--once').on('exit', r)); });
  assert.equal(code, 0, said);
  const count = async () => (await inst.env.db.query('SELECT (SELECT count(*) FROM app.members) AS members, (SELECT count(*) FROM app.decisions) AS decisions, (SELECT count(*) FROM app.tasks) AS tasks')).rows[0];
  const before = await count();
  assert.equal(Number(before.members), 6);
  people = run();
  await until('it is running', async () => said.includes('Looking after newcomers'));
  assert.deepEqual(await count(), before);
});

test('someone who joins from the public page gets into the groups, and gets answers', async () => {
  const link = await joinLink();
  const robin = await deviceWithVta('Robin');
  await robin.client.useLink(link, 'Robin');
  const api = robin.client.client(inst.url);
  const t = () => robin.client.accessToken(inst.url);
  const chat = await robin.client.chatEngine(inst.url, memoryChatStore());
  const direct = await until('a greeting', async () => (await api.conversations(await t())).conversations.find((c) => c.kind === 'direct' && c.unread));
  assert.match(((await chat.messages(direct.id))[0].content as { body: string }).body, /made up/);
  assert.ok((await api.circles(await t())).circles.some((c) => c.formality === 'formal'), 'the Lobby shows a Space');
  const open = (await api.decisions(await t())).decisions.find((d) => d.status === 'active')!;
  await api.addDecisionComment(await t(), open.id, 'I would come on Wednesdays.');
  await chat.send(direct.id, { t: 'text', body: 'Hello!' });
  await until('an answer', async () => (await chat.messages(direct.id)).length === 3);
});

test('whoever runs it can become an admin, by the name they have there', async () => {
  const erin = await deviceWithVta('Erin');
  const wait = (p: ReturnType<typeof run>) => new Promise<number | null>((r) => { p.on('exit', r); });
  assert.equal(await wait(run('--admin', 'Erin')), 1, 'nobody is called that yet');
  await erin.client.useLink(await joinLink(), 'Erin');
  assert.equal(await wait(run('--admin', 'erin')), 0, said);
  const api = erin.client.client(inst.url);
  const t = await erin.client.accessToken(inst.url);
  const asked = (await api.orgAdmins(t)).changes.find((c) => c.you.canAccept)!;
  await erin.client.acceptAdminChange(inst.url, asked.id);
  assert.equal((await api.me(await erin.client.accessToken(inst.url))).isOrgAdmin, true);
});

test('for reviewers: with --admins, everyone who joins is asked to become an admin, and nobody is without it', async () => {
  const visitor = async (name: string) => {
    const d = await deviceWithVta(name);
    await d.client.useLink(await joinLink(), name);
    const api = d.client.client(inst.url);
    const t = () => d.client.accessToken(inst.url);
    return { d, api, t, asked: async () => (await api.orgAdmins(await t())).changes.find((c) => c.you.canAccept) };
  };
  const greeted = async (v: Awaited<ReturnType<typeof visitor>>) => until('a greeting', async () => (await v.api.conversations(await v.t())).conversations.find((c) => c.kind === 'direct' && c.unread));
  const sam = await visitor('Sam');
  await greeted(sam);
  assert.equal(await sam.asked(), undefined, 'not in the public sample organization');

  const stopped = new Promise((r) => { people!.on('exit', r); });
  people!.kill();
  await stopped;
  people = run('--admins');
  const kim = await visitor('Kim');
  const asked = await until('Kim is asked', kim.asked);
  await kim.d.client.acceptAdminChange(inst.url, asked.id);
  assert.equal((await kim.api.me(await kim.t())).isOrgAdmin, true);
  // The next one is still asked, now that there are more admins.
  await until('Lee is asked', (await visitor('Lee')).asked);
});
