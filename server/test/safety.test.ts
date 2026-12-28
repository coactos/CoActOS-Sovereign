/** Blocking, reports to the admins, the word check, and deleting an identity. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { InstanceClient, memoryChatStore, type ChatEngine } from '@coactos/client-core';
import type { PushMessage } from '../src/push/push.ts';
import { deviceWithVta } from '../scripts/device-sim.ts';
import { startInstance, type RunningInstance } from './helpers.ts';

type Dev = Awaited<ReturnType<typeof deviceWithVta>>;
let inst: RunningInstance;
let ada: Dev, grace: Dev, alan: Dev, eve: Dev;
let kitchen: string;
const pushed: PushMessage[] = [];
const slur = atob('ZmFnZ290');
const api = () => new InstanceClient(inst.url);
const tok = (d: Dev) => d.client.accessToken(inst.url);
const db = () => inst.env.db;
const engines = new Map<string, ChatEngine>();
const chat = async (d: Dev) => {
  if (!engines.has(d.did)) engines.set(d.did, await d.client.chatEngine(inst.url, memoryChatStore()));
  return engines.get(d.did)!;
};
const say = async (d: Dev, id: string, body: string) => (await (await chat(d)).send(id, { t: 'text', body })).seq;
const read = async (d: Dev, id: string) => (await (await chat(d)).messages(id)).map((m) => (m.content?.t === 'text' ? m.content.body : m.removed ? 'REMOVED' : null));
const conv = async (d: Dev, id: string) => (await api().conversations(await tok(d))).conversations.find((c) => c.id === id)!;
const direct = async (d: Dev, o: Dev) => (await api().startConversation(await tok(d), { kind: 'direct', did: o.did })).id;
const feed = async (d: Dev) => (await api().notifications(await tok(d))).notifications;

before(async () => {
  inst = await startInstance('safety.example.com', { push: { send: async (m) => { pushed.push(...m); } } });
  [ada, grace, alan, eve] = [await deviceWithVta('Ada'), await deviceWithVta('Grace'), await deviceWithVta('Alan'), await deviceWithVta('Eve')];
  await ada.client.useLink(await inst.setupLink('Safe Co-op'), 'Ada');
  const url = (await api().createInvite(await tok(ada), { maxUses: 5 })).joinUrl;
  for (const [d, n] of [[grace, 'Grace'], [alan, 'Alan'], [eve, 'Eve']] as const) await d.client.useLink(url, n);
  const circle = (await api().createCircle(await tok(ada), { name: 'Kitchen', kind: 'team' })).circle.id;
  for (const d of [grace, alan, eve]) await api().addCircleMember(await tok(ada), circle, d.did);
  kitchen = (await api().conversations(await tok(ada))).conversations.find((c) => c.circleId === circle)!.id;
});
after(async () => { await inst.close(); });

test('blocking stops direct messages both ways, and news of what they write elsewhere', async () => {
  const id = await direct(alan, grace);
  await say(alan, id, 'hello');
  await api().registerPushToken(await tok(grace), 'g'.repeat(43));
  const seen = await api().setBlocked(await tok(grace), alan.did, true);
  assert.deepEqual(seen, { blocked: [{ did: alan.did, displayName: 'Alan' }], reports: null });
  await assert.rejects(say(alan, id, 'again'), (e: Error & { status?: number }) => e.status === 403 && !/block/i.test(e.message));
  await assert.rejects(say(grace, id, 'you too'), /Unblock/);
  assert.equal((await conv(grace, id)).unread, 0);
  pushed.length = 0;
  await say(alan, kitchen, 'to everyone');
  assert.equal(pushed.length, 0);
  assert.equal((await conv(grace, kitchen)).unread, 0);
  assert.equal((await conv(eve, kitchen)).unread, 1);
  await say(ada, kitchen, 'from Ada');
  assert.equal(pushed.length, 1);
  await assert.rejects(api().setBlocked(await tok(grace), grace.did, true), { status: 400 });
  // Who blocked whom is in no log.
  assert.equal((await db().query("SELECT 1 FROM app.audit_log WHERE route LIKE '%safety%'")).rowCount, 0);
  assert.deepEqual((await api().setBlocked(await tok(grace), alan.did, false)).blocked, []);
  await say(alan, id, 'thanks');
});

test('blocked people cannot start a conversation', async () => {
  await api().setBlocked(await tok(eve), alan.did, true);
  await assert.rejects(direct(alan, eve), { status: 403 });
  await api().setBlocked(await tok(eve), alan.did, false);
});

test('a reported message reaches the admins, who can remove it', async () => {
  const seq = await say(alan, kitchen, 'something nasty');
  const secret = await direct(ada, eve);
  const other = await say(ada, secret, 'private');
  const report = { subject: 'message', conversationId: kitchen, seq, quote: 'something nasty', reason: 'harassment', note: 'Not the first time' } as const;
  await assert.rejects(api().report(await tok(grace), { ...report, conversationId: secret, seq: other }), { status: 404 });
  await assert.rejects(api().report(await tok(grace), { ...report, reason: 'toString' as never }), { status: 400 });
  await assert.rejects(api().report(await tok(alan), report), { status: 400 });
  assert.deepEqual(await api().report(await tok(grace), report), { seenBy: 1 });
  const stored = (await db().query('SELECT note, quote FROM app.reports')).rows[0];
  assert.ok(!JSON.stringify(stored).includes('nasty') && !JSON.stringify(stored).includes('first time'), 'sealed');
  assert.equal((await feed(ada))[0].title, 'Someone reported a message');
  assert.equal((await api().me(await tok(ada))).safety?.reports, 1);

  assert.equal((await api().safety(await tok(grace))).reports, null);
  const [r] = (await api().safety(await tok(ada))).reports!;
  assert.deepEqual([r.quote, r.note, r.about.displayName, r.reporter.displayName, r.closed], ['something nasty', 'Not the first time', 'Alan', 'Grace', null]);
  await assert.rejects(api().closeReport(await tok(grace), r.id, { outcome: 'removed' }), { status: 403 });
  const after = await api().closeReport(await tok(ada), r.id, { outcome: 'removed', answer: 'I spoke with him.' });
  assert.equal(after.reports![0].closed?.outcome, 'removed');
  await assert.rejects(api().closeReport(await tok(ada), r.id, { outcome: 'nothing' }), { status: 409 });
  assert.ok((await read(eve, kitchen)).includes('REMOVED'));
  assert.ok(!(await read(eve, kitchen)).includes('something nasty'));
  assert.match((await feed(grace))[0].body, /removed.*I spoke/);
});

test('an admin does not see a report about themselves', async () => {
  assert.deepEqual(await api().report(await tok(grace), { subject: 'person', did: ada.did, reason: 'other' }), { seenBy: 0 });
  assert.ok((await api().safety(await tok(ada))).reports!.every((r) => r.about.did !== ada.did));
  assert.equal((await api().me(await tok(ada))).safety?.reports, 0);
  const id = (await db().query("SELECT id FROM app.reports WHERE subject = 'person'")).rows[0].id;
  await assert.rejects(api().closeReport(await tok(ada), id, { outcome: 'nothing' }), { status: 404 });
});

test('words that are only there to hurt are not posted, in chats or elsewhere, but can be reported', async () => {
  await assert.rejects(say(alan, kitchen, `you ${slur}`), /hurt/);
  await assert.rejects(api().createCircle(await tok(ada), { name: slur, kind: 'team' }), { status: 422 });
  await assert.rejects(api().createCircle(await tok(ada), { name: 'Fine', kind: 'team', description: `no ${slur}s` } as never), { status: 422 });
  await assert.rejects(api().updateProfile(await tok(eve), { displayName: slur }), { status: 422 });
  await api().report(await tok(eve), { subject: 'person', did: alan.did, reason: 'hate', note: `He called me ${slur}` });
});

test('deleting an identity takes the name and everything written in chats; leaving does not', async () => {
  const mine = await say(eve, kitchen, 'Eve was here');
  await db().query("INSERT INTO app.documents (id, title, created_by) SELECT 'd-eve', 'Diary', identity_uuid FROM app.members WHERE did = $1", [eve.did]);
  await api().leaveOrganization(await tok(eve), true);
  const row = (await db().query('SELECT * FROM app.members WHERE did = $1', [eve.did])).rows[0];
  assert.deepEqual([row.display_name, row.kind, Boolean(row.erased_at), Boolean(row.left_done_at)], ['Deleted member', 'former', true, true]);
  assert.equal((await db().query('SELECT payload FROM app.chat_messages WHERE seq = $1', [mine])).rows[0].payload, '');
  assert.equal((await db().query("SELECT 1 FROM app.documents WHERE id = 'd-eve'")).rowCount, 0);
  assert.equal((await db().query('SELECT 1 FROM app.notifications WHERE identity_uuid = $1', [row.identity_uuid])).rowCount, 0);
  assert.equal((await feed(ada))[0].title, 'A member deleted their identity');
  assert.ok((await read(grace, kitchen)).includes('REMOVED'));

  const his = await say(alan, kitchen, 'Alan was here');
  await api().leaveOrganization(await tok(alan));
  assert.equal((await db().query('SELECT display_name FROM app.members WHERE did = $1', [alan.did])).rows[0].display_name, 'Alan');
  assert.notEqual((await db().query('SELECT payload FROM app.chat_messages WHERE seq = $1', [his])).rows[0].payload, '');
});

test('an admin can delete the rest of someone who is out and no longer has the app, once, and the other admins hear of it', async () => {
  const removed = () => db().query('SELECT payload FROM app.chat_messages WHERE identity_uuid = (SELECT identity_uuid FROM app.members WHERE did = $1) AND payload <> \'\'', [alan.did]);
  assert.ok((await removed()).rowCount);
  await db().query("INSERT INTO app.documents (id, title, created_by) SELECT 'd-alan', 'Diary', identity_uuid FROM app.members WHERE did = $1", [alan.did]);

  await assert.rejects(api().formerMembers(await tok(grace)), { status: 403 });
  await assert.rejects(api().eraseFormerMember(await tok(grace), alan.did), { status: 403 });
  await assert.rejects(api().eraseFormerMember(await tok(ada), grace.did), { status: 404 }, 'not a member who is still here');
  assert.equal((await api().me(await tok(grace))).former, undefined);
  assert.equal((await api().me(await tok(ada))).former, 1, 'Eve’s name is gone already');
  const { former } = await api().formerMembers(await tok(ada));
  assert.deepEqual(former.map((f) => [f.did, f.displayName, f.removedBy]), [[alan.did, 'Alan', null]]);

  await db().query("UPDATE app.members SET is_org_admin = true WHERE did = $1", [grace.did]);
  assert.deepEqual(await api().eraseFormerMember(await tok(ada), alan.did), { erased: true, complete: true });
  const row = (await db().query('SELECT * FROM app.members WHERE did = $1', [alan.did])).rows[0];
  assert.deepEqual([row.display_name, row.kind, Boolean(row.erased_at), Boolean(row.left_done_at), row.left_by === row.identity_uuid], ['Deleted member', 'former', true, true, true]);
  assert.equal((await removed()).rowCount, 0);
  assert.equal((await db().query("SELECT 1 FROM app.documents WHERE id = 'd-alan'")).rowCount, 0);
  assert.equal((await feed(grace))[0].title, 'Ada deleted a former member’s data');
  assert.deepEqual((await api().formerMembers(await tok(ada))).former, []);
  await assert.rejects(api().eraseFormerMember(await tok(ada), alan.did), { status: 404 });
});
