/** Space modules: the app-level, per-Space enable-set (D-32). */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { InstanceClient, SPACE_MODULES } from '@coactos/client-core';
import { deviceWithVta } from '../scripts/device-sim.ts';
import { startInstance, type RunningInstance } from './helpers.ts';

let inst: RunningInstance;
type Dev = Awaited<ReturnType<typeof deviceWithVta>>;
let ada: Dev; // org admin (and the circle's creator/admin)
let grace: Dev; // ordinary member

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

  // Unset modules default to on, and the list matches the registry exactly.
  const def = await api().spaceModules(await tok(grace), circle.id);
  assert.equal(def.modules.length, SPACE_MODULES.length);
  assert.ok(def.modules.every((m) => m.enabled), 'unset modules default to on');

  // A member who is not an admin cannot change the enable-set.
  await assert.rejects(
    api().setSpaceModules(await tok(grace), circle.id, [{ module: 'chats', enabled: false }]),
    (e) => status(e) === 403,
    'a non-admin cannot toggle modules',
  );

  // An admin can turn one module off; the rest stay on.
  const set = await api().setSpaceModules(await tok(ada), circle.id, [{ module: 'chats', enabled: false }]);
  const byKey = new Map(set.modules.map((m) => [m.module, m.enabled]));
  assert.equal(byKey.get('chats'), false);
  assert.equal(byKey.get('purpose'), true);

  // The change is reflected for a member re-reading.
  const re = await api().spaceModules(await tok(grace), circle.id);
  assert.equal(re.modules.find((m) => m.module === 'chats')!.enabled, false);

  // Unknown module keys are refused rather than written.
  await assert.rejects(
    api().setSpaceModules(await tok(ada), circle.id, [{ module: 'not-a-module', enabled: true }]),
    (e) => status(e) === 400,
    'unknown modules are refused',
  );
});
