/** The general "how do I use the app" assistant: a scoped chat, not a draft. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { InstanceClient } from '@coactos/client-core';
import { deviceWithVta } from '../scripts/device-sim.ts';
import { startInstance, type RunningInstance } from './helpers.ts';

let inst: RunningInstance;
type Dev = Awaited<ReturnType<typeof deviceWithVta>>;
let ada: Dev;
let grace: Dev;

const api = () => new InstanceClient(inst.url);
const tok = (d: Dev) => d.client.accessToken(inst.url);
const status = (e: unknown) => (e as { status?: number }).status;

let fake: Server;
let fakeUrl: string;
const seen: Array<{ path: string; body: any }> = [];

before(async () => {
  fake = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    seen.push({ path: req.url ?? '', body });
    res.setHeader('content-type', 'application/json');
    const last = (body.messages.at(-1).content as string) ?? '';
    const text = last.includes('invite') ? 'Open the organization, choose "Invite people", and share the link.' : "Hi — what would you like to do in CoActOS?";
    res.end(JSON.stringify({ content: [{ type: 'text', text }], usage: { input_tokens: 20, output_tokens: 20 } }));
  });
  await new Promise<void>((ok) => fake.listen(0, '127.0.0.1', ok));
  fakeUrl = `http://127.0.0.1:${(fake.address() as { port: number }).port}`;

  inst = await startInstance('general.example.com');
  ada = await deviceWithVta('Ada');
  await ada.client.useLink(await inst.setupLink('Acme Co-op'), 'Ada');
  const joinUrl = (await api().createInvite(await tok(ada), { maxUses: 10 })).joinUrl;
  grace = await deviceWithVta('Grace');
  await grace.client.useLink(joinUrl, 'Grace');
  await api().addAiProvider(await tok(ada), { kind: 'anthropic', apiKey: 'sk-test', baseUrl: `${fakeUrl}/anthropic` });
});

after(async () => {
  await inst.close();
  fake.close();
});

test('general: a chat scoped to using the app; it is not a draft', async () => {
  const g = await tok(grace);
  // Anyone with ai.assist (default: verified members) can ask — no circle permission is needed.
  const c = (await api().startAiConversation(g, 'general', {})).conversation;
  assert.equal(c.kind, 'general');
  assert.equal(c.status, 'active');
  assert.equal(c.messages.length, 1);
  assert.equal(c.messages[0].role, 'assistant');

  // The instructions scope it to CoActOS and tell it to decline anything unrelated.
  const startReq = seen.find((s) => s.path === '/anthropic/v1/messages')!;
  assert.match(startReq.body.system, /CoActOS/);
  assert.match(startReq.body.system, /decline in one short sentence/);
  assert.match(startReq.body.system, /Workboards/);
  assert.match(startReq.body.system, /Do not answer the off-topic question/);
  assert.match(startReq.body.system, /member of "Acme Co-op"|Acme Co-op/);

  const c2 = (await api().sayInAiConversation(g, c.id, 'How do I invite someone?')).conversation;
  assert.equal(c2.messages.at(-1)!.content, 'Open the organization, choose "Invite people", and share the link.');

  // A general conversation cannot be turned into a form.
  await assert.rejects(api().finishAiConversation(g, c.id), (e) => status(e) === 409);

  // It stays private to the person (no other member can read it).
  await assert.rejects(api().deleteAiConversation(await tok(ada), c.id), (e) => status(e) === 404);
  await api().deleteAiConversation(g, c.id);
});