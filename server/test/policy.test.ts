/**
 * A community's policy: read its rules through the stack's own engine, and apply one
 * for the community (docs/plan.md §13.11, §13.12, §14).
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { InstanceClient } from '@coactos/client-core';
import { deviceWithVta } from '../scripts/device-sim.ts';
import { startInstance, type RunningInstance } from './helpers.ts';

let inst: RunningInstance;
type Dev = Awaited<ReturnType<typeof deviceWithVta>>;
let ada: Dev; // org admin
let grace: Dev; // plain member

const api = () => new InstanceClient(inst.url);
const tok = (d: Dev) => d.client.accessToken(inst.url);
const status = (e: unknown) => (e as { status?: number }).status;

before(async () => {
  inst = await startInstance('policy.example.com');
  ada = await deviceWithVta('Ada');
  await ada.client.useLink(await inst.setupLink('Acme Co-op'), 'Ada');
  const inv = await api().createInvite(await tok(ada), { maxUses: 5 });
  grace = await deviceWithVta('Grace');
  await grace.client.useLink(inv.joinUrl, 'Grace');
});
after(async () => { await inst.close(); });

/** The organization's own VTN DID — the community every Space here sits inside. */
async function vtnDid(): Promise<string> {
  const row = (await inst.env.db.query('SELECT vtn_did FROM app.instance WHERE id = 1')).rows[0] as { vtn_did: string };
  return row.vtn_did;
}

test('the rules are read through the stack, and a fresh community applies none of its own', async () => {
  const policy = await api().communityPolicy(await tok(ada), await vtnDid());
  assert.equal(policy.name, 'Acme Co-op');
  // What this node can apply is what its catalog defines.
  assert.ok(policy.catalog.includes('task:p2pts:rule:claim-type-allow:0.1'));
  assert.ok(policy.catalog.length >= 10, `expected a populated catalog, got ${policy.catalog.length}`);
  // Nothing applied yet: the platform default governs.
  assert.deepEqual(policy.bindings, []);
  assert.deepEqual(policy.rules, []);
  assert.deepEqual(policy.claimTypes, []);
});

test('an admin applies a rule; it resolves, and an unknown rule type is refused', async () => {
  const did = await vtnDid();
  // A rule that ships in the catalog: applying it makes the engine resolve it.
  const applied = await api().setPolicyBinding(await tok(ada), { did, ruleType: 'task:p2pts:rule:vic-issue:0.1' });
  assert.deepEqual(applied.bindings.map((b) => [b.ruleType, b.enabled]), [['task:p2pts:rule:vic-issue:0.1', true]]);
  assert.ok(applied.rules.some((r) => r.id === 'vic-issue'), 'the applied rule is resolved for this community');

  // A rule this node's catalog does not define is refused, not written dangling —
  // the stack would ignore it silently, which is exactly what we must not allow.
  await assert.rejects(
    api().setPolicyBinding(await tok(ada), {
      did, ruleType: 'task:p2pts:rule:coactos-join-request:0.1', params: { min_approvals: 3 },
    }),
    (e: unknown) => status(e) === 409 && /not in this instance's rule catalog/.test((e as Error).message),
  );
  assert.equal((await api().communityPolicy(await tok(ada), did)).bindings.length, 1, 'nothing was written');
});

test('a params-driven binding can be applied and turned off without losing the record', async () => {
  const did = await vtnDid();
  const ruleType = 'task:p2pts:rule:claim-type-allow:0.1#MemberCard';
  const on = await api().setPolicyBinding(await tok(ada), { did, ruleType, params: { claim_type: 'MemberCard' } });
  assert.deepEqual(on.claimTypes, ['MemberCard'], 'the claim type is permitted');

  const off = await api().setPolicyBinding(await tok(ada), { did, ruleType, enabled: false, params: { claim_type: 'MemberCard' } });
  assert.deepEqual(off.claimTypes, [], 'a disabled binding contributes nothing');
  assert.equal(off.bindings.filter((b) => b.ruleType === ruleType).length, 1, 'the row is kept');
  assert.equal(off.bindings.find((b) => b.ruleType === ruleType)?.enabled, false);
});

test('changing a community\u2019s rules is governed: an ordinary member may not', async () => {
  const did = await vtnDid();
  await assert.rejects(
    api().setPolicyBinding(await tok(grace), { did, ruleType: 'task:p2pts:rule:vic-issue:0.1', enabled: false }),
    (e: unknown) => status(e) === 403,
  );
  // …but anyone in the organization may read them.
  const read = await api().communityPolicy(await tok(grace), did);
  assert.ok(read.catalog.length >= 10);
});
