/** Space modules: the app-level, per-Space enable-set (D-32). */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_SPACE_MODULES, InstanceClient, SPACE_MODULES } from '@coactos/client-core';
import { deviceWithVta } from '../scripts/device-sim.ts';
import { startInstance, type RunningInstance } from './helpers.ts';

let inst: RunningInstance;
type Dev = Awaited<ReturnType<typeof deviceWithVta>>;
let ada: Dev;
let grace: Dev;

const api = () => new InstanceClient(inst.url);
const tok = (d: Dev) => d.client.accessToken(inst.url);
const status = (e: unknown) => (e as { status?: number }).status;

before(async () => {
  inst = await startInstance('modules.example.com');
  ada = await deviceWithVta('Ada');
  await ada.client.useLink(await inst.setupLink('Acme Co-op'), 'Ada');
  const inv = await api().createInvite(await tok(ada), { maxUses: 5 });
  grace = await deviceWithVta('Grace');
  await grace.client.useLink(inv.joinUrl, 'Grace');
});
after(async () => { await inst.close(); });

test('every module is on by default; an admin can turn one off and a member sees the result', async () => {
  const { circle } = await api().createCircle(await tok(ada), { name: 'Working circle', kind: 'team' });
  await api().addCircleMember(await tok(ada), circle.id, grace.did);

  const def = await api().spaceModules(await tok(grace), circle.id);
  assert.equal(def.modules.length, SPACE_MODULES.length);
  assert.ok(def.modules.every((m) => m.enabled), 'unset modules default to on');

  await assert.rejects(
    api().setSpaceModules(await tok(grace), circle.id, [{ module: 'chats', enabled: false }]),
    (e) => status(e) === 403, 'a non-admin cannot toggle modules',
  );

  const set = await api().setSpaceModules(await tok(ada), circle.id, [{ module: 'chats', enabled: false }]);
  assert.equal(new Map(set.modules.map((m) => [m.module, m.enabled])).get('chats'), false);
  assert.equal(new Map(set.modules.map((m) => [m.module, m.enabled])).get('purpose'), true);

  const re = await api().spaceModules(await tok(grace), circle.id);
  assert.equal(re.modules.find((m) => m.module === 'chats')!.enabled, false);

  await assert.rejects(
    api().setSpaceModules(await tok(ada), circle.id, [{ module: 'not-a-module', enabled: true }]),
    (e) => status(e) === 400, 'unknown modules are refused',
  );
});

test('Skills and Assets schemas are live, scoped to the Space and keyed by the member VTA uuid', async () => {
  const { circle } = await api().createCircle(await tok(ada), { name: 'Module demo', kind: 'team' });
  const db = inst.env.db;
  const uuid = (await db.query('SELECT identity_uuid FROM app.members WHERE did = $1', [ada.did])).rows[0].identity_uuid;

  await db.query("INSERT INTO app.space_skills (id, circle_id, name, category, created_by) VALUES ('sk1', $1, 'Facilitation', 'governance', $2)", [circle.id, uuid]);
  await db.query("INSERT INTO app.space_skill_members (id, circle_id, skill_id, identity_uuid, mastery) VALUES ('skm1', $1, 'sk1', $2, 'expert')", [circle.id, uuid]);
  await db.query("INSERT INTO app.space_assets (id, circle_id, kind, name, content_ref, binding, created_by) VALUES ('a1', $1, 'external', 'Charter', 'https://example.com/charter', 'reference', $2)", [circle.id, uuid]);
  await db.query("INSERT INTO app.space_asset_versions (id, asset_id, version, content_ref, binding, created_by) VALUES ('av1', 'a1', 1, 'https://example.com/charter', 'reference', $1)", [uuid]);

  assert.equal((await db.query('SELECT count(*)::int AS n FROM app.space_skills WHERE circle_id = $1', [circle.id])).rows[0].n, 1);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM app.space_assets WHERE created_by = $1', [uuid])).rows[0].n, 1);
  assert.equal((await db.query("SELECT count(*)::int AS n FROM app.space_asset_versions WHERE asset_id = 'a1'", [])).rows[0].n, 1);

  const mods = (await api().spaceModules(await tok(ada), circle.id)).modules.map((m) => m.module);
  assert.ok(mods.includes('skills') && mods.includes('assets'));
});

test('a new Space is offered every module, already checked', () => {
  assert.deepEqual([...DEFAULT_SPACE_MODULES], SPACE_MODULES.map((m) => m.key));
});
