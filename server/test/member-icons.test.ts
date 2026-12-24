/** A member's icon, the membership card they present, and paging and filtering notifications. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { InstanceClient, ICON_COLORS, iconColor, initialsOf } from '@coactos/client-core';
import { deviceWithVta } from '../scripts/device-sim.ts';
import { imageSize } from '../src/images.ts';
import { CARD_TTL_MS, MemberIconService } from '../src/identity/member-icon-service.ts';
import { startInstance, type RunningInstance } from './helpers.ts';

let inst: RunningInstance;
type Dev = Awaited<ReturnType<typeof deviceWithVta>>;
let ada: Dev; let grace: Dev;
const api = () => new InstanceClient(inst.url);
const tok = (d: Dev) => d.client.accessToken(inst.url);
const refused = (p: Promise<unknown>, code: number) => assert.rejects(p, (e) => (e as { status?: number }).status === code);
const picture = async (w: number, h: number, mime = 'image/png'): Promise<Buffer> => {
  const Jimp = createRequire(import.meta.url)('jimp-compact');
  return Buffer.from(await new Jimp(w, h, 0x5146c4ff).getBufferAsync(mime));
};

before(async () => {
  inst = await startInstance('icons.example.com');
  ada = await deviceWithVta('Ada');
  await ada.client.useLink(await inst.setupLink('Acme <Co-op>'), 'Ada Lovelace');
  const inv = await api().createInvite(await tok(ada), { maxUses: 5 });
  grace = await deviceWithVta('Grace'); await grace.client.useLink(inv.joinUrl, 'Grace');
});
after(async () => { await inst.close(); });

test('initials and a steady colour until something is chosen', () => {
  assert.equal(initialsOf('  ada  king lovelace '), 'AK');
  assert.equal(iconColor(null, 'did:x'), iconColor({ color: null, picture: null }, 'did:x'));
  assert.ok((ICON_COLORS as readonly string[]).includes(iconColor(null, 'did:y')));
});

test('white initials are readable on every colour offered', () => {
  const light = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((n, v, i) => n + v * [0.2126, 0.7152, 0.0722][i], 0);
  for (const c of ICON_COLORS) assert.ok(1.05 / (light(c) + 0.05) >= 4.5, c);
});

test('a member sets a colour and a picture, and everyone sees them', async () => {
  await api().setIcon(await tok(ada), { color: ICON_COLORS[2] });
  await refused(api().setIcon(await tok(ada), { color: '#ffffff' }), 400);
  const { icon } = await api().setIcon(await tok(ada), { data: (await picture(600, 300)).toString('base64') });
  assert.match(icon.picture!, /^\/member-picture\/[\w-]{24}$/);
  assert.equal(icon.color, ICON_COLORS[2]);
  const res = await fetch(inst.url + icon.picture);
  assert.equal(res.headers.get('content-type'), 'image/png');
  assert.deepEqual(imageSize(Buffer.from(await res.arrayBuffer())), { width: 256, height: 256, mime: 'image/png' });

  const seen = (await api().people(await tok(grace))).people;
  assert.deepEqual(seen.map((p) => [p.displayName, p.icon.picture]), [['Ada Lovelace', icon.picture], ['Grace', null]]);
  assert.deepEqual((await api().member(await tok(grace), ada.did)).icon, icon);

  // A new picture gets a new name; the old one is gone.
  const next = (await api().setIcon(await tok(ada), { data: (await picture(40, 80, 'image/jpeg')).toString('base64') })).icon;
  assert.notEqual(next.picture, icon.picture);
  assert.equal((await fetch(inst.url + icon.picture)).status, 404);
  assert.equal((await fetch(inst.url + next.picture)).headers.get('content-type'), 'image/jpeg');

  assert.equal((await api().setIcon(await tok(ada), { url: 'https://example.com/me.jpg' })).icon.picture, 'https://example.com/me.jpg');
  assert.equal((await fetch(inst.url + next.picture)).status, 404);
  assert.equal((await api().setIcon(await tok(ada), { removePicture: true })).icon.picture, null);
});

test('links that are not https and files that are not usable pictures are refused', async () => {
  const t = await tok(ada);
  for (const url of ['http://example.com/a.jpg', 'javascript:alert(1)', 'https://me:pw@example.com/a.jpg', 'x']) await refused(api().setIcon(t, { url }), 400);
  await refused(api().setIcon(t, { data: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>').toString('base64') }), 400);
  // A small file that claims to unpack to an enormous picture is refused before it is decoded.
  const bomb = await picture(2, 2);
  bomb.writeUInt32BE(60_000, 16); bomb.writeUInt32BE(60_000, 20);
  await refused(api().setIcon(t, { data: bomb.toString('base64') }), 400);
  assert.equal((await api().me(t)).icon!.picture, null);
});

test('a card being shown says who they are; it stops with the next one, and when they are no longer a member', async () => {
  const first = await api().presentCard(await tok(ada));
  let res = await fetch(first.url);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  const html = await res.text();
  assert.match(html, /Ada Lovelace/);
  assert.match(html, /Acme &lt;Co-op&gt;/);
  assert.ok(!first.url.includes('did') && !html.includes(ada.did), 'their address is not given away');

  const card = await api().presentCard(await tok(grace));
  const again = await api().presentCard(await tok(ada));
  res = await fetch(first.url);
  assert.equal(res.status, 404);
  assert.ok(!(await res.text()).includes('Ada'));
  assert.equal((await fetch(again.url)).status, 200);
  await inst.env.db.query('UPDATE app.member_contexts SET revoked_at = now() WHERE identity_uuid = (SELECT identity_uuid FROM app.members WHERE did = $1)', [grace.did]);
  assert.equal((await fetch(card.url)).status, 404);
  await inst.env.db.query('UPDATE app.member_contexts SET revoked_at = NULL');
});

test('a card runs out after five minutes', async () => {
  const icons = new MemberIconService({ db: inst.env.db, publicUrl: inst.url });
  const m = (await inst.env.db.query('SELECT identity_uuid, did FROM app.members WHERE did = $1', [ada.did])).rows[0];
  const id = icons.present({ identityUuid: m.identity_uuid } as never, 1000).url.split('/').pop()!;
  assert.ok(await icons.card(id, 1000 + CARD_TTL_MS - 1));
  assert.equal(await icons.card(id, 1000 + CARD_TTL_MS), null);
});

test('unread notifications are found however far back they are', async () => {
  const uuid = (await inst.env.db.query('SELECT identity_uuid FROM app.members WHERE did = $1', [grace.did])).rows[0].identity_uuid;
  for (let i = 0; i < 60; i += 1) {
    await inst.env.db.query("INSERT INTO app.notifications (identity_uuid, kind, title, read_at) VALUES ($1, 'vote.opened', $2, CASE WHEN $3 THEN NULL ELSE now() END)", [uuid, `n${i}`, i === 0]);
  }
  const t = await tok(grace);
  const page = await api().notifications(t);
  assert.deepEqual([page.notifications.length, page.more, page.notifications[0].title], [50, true, 'n59']);
  const rest = await api().notifications(t, { before: page.notifications.at(-1)!.id });
  assert.deepEqual([rest.notifications.length, rest.more], [10, false]);
  assert.deepEqual((await api().notifications(t, { unread: true })).notifications.map((n) => n.title), ['n0']);
});
