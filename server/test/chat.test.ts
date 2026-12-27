/** End-to-end encrypted chat: Sender Keys, epochs, devices, delivery, push. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { ed25519 } from '@noble/curves/ed25519.js';
import {
  InstanceClient, LinkedBrowserClient, memoryChatStore, newAgreementKeyPair, parseCoactosLink, verifyMemberDevices,
  type BrowserSigner, type ChatEngine, type LinkStore,
} from '@coactos/client-core';
import type { PushMessage } from '../src/push/push.ts';
import { deviceWithVta } from '../scripts/device-sim.ts';
import { startInstance, type RunningInstance } from './helpers.ts';

let inst: RunningInstance;
type Dev = Awaited<ReturnType<typeof deviceWithVta>>;
let grace: Dev; // org admin, runs Kitchen
let alan: Dev;
let joinUrl: string;
let kitchen: string;
const pushed: PushMessage[] = [];

const api = () => new InstanceClient(inst.url);
const tok = (d: Dev) => d.client.accessToken(inst.url);
const status = (e: unknown) => (e as { status?: number }).status;
const engines = new Map<string, ChatEngine>();
const chat = async (d: Dev) => {
  if (!engines.has(d.did)) engines.set(d.did, await d.client.chatEngine(inst.url, memoryChatStore()));
  return engines.get(d.did)!;
};
const texts = (ms: Array<{ content: { t: string; body?: string } | null }>) => ms.map((m) => (m.content?.t === 'text' ? m.content.body : null));

before(async () => {
  inst = await startInstance('chat.example.com', { push: { send: async (m) => { pushed.push(...m); } } });
  grace = await deviceWithVta('Grace');
  await grace.client.useLink(await inst.setupLink('Acme Co-op'), 'Grace');
  joinUrl = (await api().createInvite(await tok(grace), { maxUses: 10 })).joinUrl;
  alan = await deviceWithVta('Alan');
  await alan.client.useLink(joinUrl, 'Alan');
  kitchen = (await api().createCircle(await tok(grace), { name: 'Kitchen', kind: 'team' })).circle.id;
  await api().addCircleMember(await tok(grace), kitchen, alan.did);
});
after(async () => { await inst.close(); });

const kitchenConversation = async (d: Dev) => (await api().conversations(await tok(d))).conversations.find((c) => c.circleId === kitchen)!;

test('an offline member gets a content-free push and decrypts the backlog when back', async () => {
  const conv = await kitchenConversation(grace);
  assert.equal(conv.title, 'Kitchen');
  // Alan's phone registered for push, then went offline.
  await api().registerPushToken(await tok(alan), 'alan-phone-token', 'apns');

  const g = await chat(grace);
  await g.send(conv.id, { t: 'text', body: 'Delivery comes at 7 tomorrow' });
  await g.send(conv.id, { t: 'text', body: 'Can someone open up?' });
  assert.equal(pushed.length, 2);
  assert.deepEqual(pushed[0], { platform: 'apns', to: 'alan-phone-token', title: 'Acme Co-op', body: 'You have a new message', data: { conversationId: conv.id, instance: 'chat.example.com' } });
  assert.ok(pushed.every((p) => !JSON.stringify(p).includes('Delivery')), 'no content in push');

  // Alan comes back: unread count, then the backlog decrypts on his phone.
  assert.equal((await kitchenConversation(alan)).unread, 2);
  const a = await chat(alan);
  const msgs = await a.messages(conv.id);
  assert.deepEqual(texts(msgs), ['Delivery comes at 7 tomorrow', 'Can someone open up?']);
  assert.deepEqual(msgs.map((m) => m.senderName), ['Grace', 'Grace']);
  await a.send(conv.id, { t: 'text', body: 'I will' });
  assert.deepEqual(texts(await g.messages(conv.id)).slice(-1), ['I will']);
  await api().markChatRead(await tok(alan), conv.id, msgs[1].seq);
  assert.equal((await kitchenConversation(alan)).unread, 0);
});

test('a linked browser gets its own keys (certified by the phone) and reads along', async () => {
  const secret = ed25519.utils.randomSecretKey();
  const signer: BrowserSigner = { publicKey: ed25519.getPublicKey(secret), sign: async (d) => ed25519.sign(d, secret) };
  let link: { deviceId: string; did: string } | null = null;
  const store: LinkStore = { get: async () => link, set: async (v) => { link = v; }, clear: async () => { link = null; } };
  const browser = new LinkedBrowserClient(inst.url, signer, store);
  const chatKeys = newAgreementKeyPair();
  const start = await browser.startLink('Firefox on Linux', chatKeys.publicKey);
  const preview = await grace.client.linkPreview(inst.url, parseCoactosLink(start.linkUrl).token);
  assert.equal(preview.fingerprint, start.fingerprint, 'both sides compute the same code from the keys');
  await grace.client.approveLink(inst.url, parseCoactosLink(start.linkUrl).token);
  await browser.waitForApproval(start.sessionId, { intervalMs: 10 });

  const conv = await kitchenConversation(grace);
  assert.ok(conv.epoch > 1, 'a new device starts a new epoch');
  const b = await browser.chatEngine(chatKeys, memoryChatStore());
  // Messages from before the browser existed were not delivered to it.
  assert.ok((await b.messages(conv.id)).every((m) => m.content === null));
  await b.send(conv.id, { t: 'text', body: 'Typed on the laptop' });
  assert.deepEqual(texts(await (await chat(alan)).messages(conv.id)).slice(-1), ['Typed on the laptop']);
  await (await chat(grace)).send(conv.id, { t: 'text', body: 'Seen on both' });
  assert.deepEqual(texts(await b.messages(conv.id)).slice(-1), ['Seen on both']);
});

test('a removed member cannot decrypt new messages; a newcomer reads only from joining', async () => {
  const conv = await kitchenConversation(grace);
  const before = (await api().chatMessages(await tok(grace), conv.id)).messages.length;
  await api().removeCircleMember(await tok(grace), kitchen, alan.did);
  const g = await chat(grace);
  await g.send(conv.id, { t: 'text', body: 'Alan has moved to the garden team' });

  // Alan can no longer fetch it…
  await assert.rejects(api().chatConversation(await tok(alan), conv.id), (e) => status(e) === 403);
  const alanView = await api().chatMessages(await tok(alan), conv.id);
  assert.equal(alanView.messages.length, before, 'only what he could see while a member');
  // …and even with the ciphertext in hand, no key for it was ever delivered to his devices.
  const raw = (await inst.env.db.query('SELECT sender_key_id FROM app.chat_messages WHERE conversation_id = $1 ORDER BY seq DESC LIMIT 1', [conv.id])).rows[0];
  const alanDevice = (await api().chatMe(await tok(alan))).deviceId;
  const envs = await inst.env.db.query('SELECT 1 FROM app.chat_key_envelopes WHERE sender_key_id = $1 AND recipient_device_id = $2', [raw.sender_key_id, alanDevice]);
  assert.equal(envs.rowCount, 0);

  // Lin joins: earlier messages are not hers to read; new ones are.
  const lin = await deviceWithVta('Lin');
  await lin.client.useLink(joinUrl, 'Lin');
  await api().addCircleMember(await tok(grace), kitchen, lin.did);
  const l = await chat(lin);
  assert.equal((await l.messages(conv.id)).length, 0, 'history before joining is not delivered');
  await g.send(conv.id, { t: 'text', body: 'Welcome, Lin' });
  assert.deepEqual(texts(await l.messages(conv.id)), ['Welcome, Lin']);
});

test('the database holds no plaintext', async () => {
  const dump = JSON.stringify((await inst.env.db.query(
    `SELECT (SELECT json_agg(payload) FROM app.chat_messages) AS m, (SELECT json_agg(envelope) FROM app.chat_key_envelopes) AS e`,
  )).rows[0]);
  for (const s of ['Delivery comes', 'open up', 'I will', 'laptop', 'garden team', 'Welcome, Lin']) assert.ok(!dump.includes(s), s);
});

test('direct messages; devices the directory cannot prove are never given keys', async () => {
  const { id } = await api().startConversation(await tok(grace), { kind: 'direct', did: alan.did });
  assert.equal((await api().startConversation(await tok(alan), { kind: 'direct', did: grace.did })).id, id, 'one conversation per pair');
  await (await chat(grace)).send(id, { t: 'text', body: 'Thanks for the help' });
  assert.deepEqual(texts(await (await chat(alan)).messages(id)), ['Thanks for the help']);

  // A device slipped into the directory without the member's proof is rejected on the device.
  const { members } = await api().chatDirectory(await tok(grace), [alan.did]);
  const forged = { ...members[0], devices: [...members[0].devices, { id: 'evil', kind: 'browser' as const, agreementKey: members[0].devices[0].agreementKey }] };
  const v = verifyMemberDevices(forged);
  assert.deepEqual(v.rejected.map((r) => r.id), ['evil']);
  const swapped = { ...members[0], devices: [{ ...members[0].devices[0], agreementKey: Buffer.from(newAgreementKeyPair().publicKey).toString('base64') }] };
  assert.equal(verifyMemberDevices(swapped).devices.length, 0, 'a replaced phone key fails');
});

test('long polling wakes a waiting device when a message arrives', async () => {
  const conv = await kitchenConversation(grace);
  const { latestSeq } = await api().chatEvents(await tok(grace), 0, 0);
  const t0 = Date.now();
  const waiting = api().chatEvents(await tok(grace), latestSeq, 10);
  await new Promise((r) => setTimeout(r, 100));
  const linDev = [...engines.entries()].find(([did]) => did !== grace.did && did !== alan.did)![1];
  await linDev.send(conv.id, { t: 'text', body: 'ping' });
  // It wakes on the first event (here Lin's new sender key, then the message); clients simply poll again.
  let r = await waiting;
  assert.ok(r.events.length > 0 || r.latestSeq > latestSeq);
  while (r.latestSeq <= latestSeq) r = await api().chatEvents(await tok(grace), latestSeq, 10);
  assert.ok(Date.now() - t0 < 5000, 'woke up early instead of waiting out the timeout');
});

test('unread messages are counted per device, and reading them says so at once', async () => {
  const conv = await api().startConversation(await tok(grace), { kind: 'direct', did: alan.did });
  const count = async (d: Dev) => (await api().chatEvents(await tok(d), 0, 0)).unreadMessages;
  const last = (await api().chatEvents(await tok(alan), 0, 0)).latestSeq;
  await api().markChatRead(await tok(alan), conv.id, last);
  const before = await count(alan);
  const mine = await count(grace);
  await (await chat(grace)).send(conv.id, { t: 'text', body: 'news' });
  assert.equal(await count(alan), before! + 1);
  assert.ok((await count(grace))! <= mine!, 'your own message is not news to you');
  const { latestSeq } = await api().chatEvents(await tok(alan), 0, 0);
  const waiting = api().chatEvents(await tok(alan), latestSeq, 10);
  await new Promise((r) => setTimeout(r, 100));
  await api().markChatRead(await tok(alan), conv.id, latestSeq);
  assert.equal((await waiting).unreadMessages, before);
});

test('a phone that hangs up gets a push for the next message', async () => {
  const conv = await api().startConversation(await tok(grace), { kind: 'direct', did: alan.did });
  await api().registerPushToken(await tok(alan), 'alan-phone', 'fcm');
  const { latestSeq } = await api().chatEvents(await tok(alan), 0, 0);
  const app = new AbortController();
  const waiting = api().chatEvents(await tok(alan), latestSeq, 20, app.signal).catch(() => null);
  await new Promise((r) => setTimeout(r, 150));
  app.abort();
  await waiting;
  await new Promise((r) => setTimeout(r, 150));
  const had = pushed.length;
  await (await chat(grace)).send(conv.id, { t: 'text', body: 'are you there?' });
  assert.deepEqual(pushed.slice(had).map((p) => p.to), ['alan-phone']);
});

test('people in a private conversation may vote there; nobody else sees it, and organization votes stay for admins', async () => {
  // Grace is an organization admin, and not in these conversations.
  const vera = await deviceWithVta('Vera');
  await vera.client.useLink(joinUrl, 'Vera');
  const g = await tok(vera); const a = await tok(alan); const admin = await tok(grace);
  const direct = await api().startConversation(g, { kind: 'direct', did: alan.did });
  const { vote } = await api().createVote(g, { conversationId: direct.id, title: 'Tea at four?', voteType: 'yes_no' });
  assert.deepEqual((await api().vote(a, vote.id)).voters.map((x) => x.displayName).sort(), ['Alan', 'Vera']);
  for (const t of [g, a]) {
    assert.ok((await api().votes(t)).votes.some((v) => v.id === vote.id));
    assert.ok((await api().votes(t, { circleId: null })).votes.some((v) => v.id === vote.id));
  }
  // Not for the organization, including its admins.
  assert.ok(!(await api().votes(admin)).votes.some((v) => v.id === vote.id));
  assert.ok(!(await api().votes(admin, { circleId: null })).votes.some((v) => v.id === vote.id));
  for (const act of [() => api().vote(admin, vote.id), () => api().castVote(admin, vote.id, 'yes'), () => api().closeVote(admin, vote.id)]) {
    await assert.rejects(act(), (e) => status(e) === 404);
  }
  await assert.rejects(api().createVote(g, { title: 'For everyone', voteType: 'yes_no' }), (e) => status(e) === 403, 'an organization vote still needs the rule');
  // Someone who left can no longer start one.
  const adhoc = await api().startConversation(g, { kind: 'adhoc', title: 'Lunch', dids: [alan.did] });
  await api().changeConversationMembers(a, adhoc.id, { leave: true });
  await assert.rejects(api().createVote(a, { conversationId: adhoc.id, title: 'x', voteType: 'yes_no' }), (e) => status(e) === 403);
  assert.deepEqual((await api().createVote(g, { conversationId: adhoc.id, title: 'y', voteType: 'yes_no' })).voters.map((x) => x.displayName), ['Vera']);
});

test('a vote in a Space’s own conversation follows the Space’s rules', async () => {
  const g = await tok(grace); const a = await tok(alan);
  const space = (await api().createCircle(g, { name: 'Bakery', kind: 'team' })).circle.id;
  await api().addCircleMember(g, space, alan.did);
  const conv = (await api().conversations(a)).conversations.find((c) => c.circleId === space)!;
  assert.equal((await api().createVote(a, { conversationId: conv.id, title: 'Rye?', voteType: 'yes_no' })).vote.circleId, space);
  await api().setRule(g, space, 'vote.start', { actor_is_group_admin: true });
  await assert.rejects(api().createVote(a, { conversationId: conv.id, title: 'x', voteType: 'yes_no' }), (e) => status(e) === 403);
  // Out of the Space, out of its conversation.
  await api().setRule(g, space, 'vote.start', null);
  await api().removeCircleMember(g, space, alan.did);
  await assert.rejects(api().createVote(a, { conversationId: conv.id, title: 'x', voteType: 'yes_no' }), (e) => status(e) === 403);
});

test('a vote started in a conversation is a shared record; the message only points to it', async () => {
  const { id } = await api().startConversation(await tok(grace), { kind: 'adhoc', title: 'Picnic', dids: [alan.did] });
  const v = await api().createVote(await tok(grace), { conversationId: id, title: 'Saturday?', voteType: 'yes_no' });
  assert.deepEqual(v.voters.map((x) => x.displayName).sort(), ['Alan', 'Grace']);
  await (await chat(grace)).send(id, { t: 'vote', voteId: v.vote.id, title: 'Saturday?' });
  const [m] = await (await chat(alan)).messages(id);
  assert.deepEqual(m.content, { t: 'vote', voteId: v.vote.id, title: 'Saturday?' });
  await api().castVote(await tok(alan), v.vote.id, 'yes');
  const lin = await deviceWithVta('Mo');
  await lin.client.useLink(joinUrl, 'Mo');
  await assert.rejects(api().createVote(await tok(lin), { conversationId: id, title: 'x', voteType: 'yes_no' }), (e) => status(e) === 403);
});
