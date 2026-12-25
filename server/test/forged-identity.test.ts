/** Nobody joins, applies or gets chat keys as someone else by sending a rotation log that is not theirs. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { buildContextDelegation, type RotationLogEntry } from '@coactos/vta-core';
import { CONTEXT_ID, InstanceClient, signedStatement, verifyMemberDevices } from '@coactos/client-core';
import { ed25519ToX25519, generateEd25519KeyPair, signEd25519 } from '@p2p-trust-stack/core/crypto/primitives.js';
import { encodeLog, forgedGenesis, forgedLastEntry, type ForgedLog } from '../../vta-core/test/forged-logs.ts';
import { persistPushedRotationLog } from '@p2p-trust-stack/core/services/rotation-log-sync.js';
import { rotationEntryToJson } from '@p2p-trust-stack/core/did/rotation-entry-codec.js';
import { checkStoredIdentities } from '../src/identity/check-stored.ts';
import { deviceWithVta } from '../scripts/device-sim.ts';
import { startInstance, type RunningInstance } from './helpers.ts';

let inst: RunningInstance;
let ada: Awaited<ReturnType<typeof deviceWithVta>>;
const api = () => new InstanceClient(inst.url);
const tok = () => ada.client.accessToken(inst.url);

before(async () => {
  inst = await startInstance('forged.example.com');
  ada = await deviceWithVta('Ada');
  await ada.client.useLink(await inst.setupLink('Careful Co-op'), 'Ada');
});
after(async () => { await inst.close(); });

async function ticket(mode: 'join' | 'apply', token: string) {
  await api().setOrgLanding(await tok(), { joinButton: mode });
  await inst.env.db.query('INSERT INTO app.join_tickets (id, mode, token_hash, expires_at) VALUES ($1, $2, $3, $4)',
    [`t-${token}`, mode, createHash('sha256').update(token).digest('hex'), new Date(Date.now() + 3600_000)]);
  return token;
}

const post = async (path: string, body: unknown) => {
  const r = await fetch(inst.url + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: r.status, body: await r.json() };
};

/** Everything the forger can make with their own keys. */
function presentation(did: string, f: ForgedLog) {
  const ctx = generateEd25519KeyPair();
  const agreement = ed25519ToX25519(ctx.secretKey);
  const delegation = buildContextDelegation({
    vtaDid: did, rootSecretKey: f.root.secretKey, rootKeyVersion: f.version, contextId: CONTEXT_ID,
    contextSigningPublicKey: ctx.publicKey, contextAgreementPublicKey: agreement.publicKey, validUntil: Math.floor(Date.now() / 1000) + 3600,
  });
  return { ctx, agreement, delegation, rotationLog: encodeLog(f.log) };
}

async function send(mode: 'join' | 'apply', token: string, did: string, f: ForgedLog, signingKey?: 'vta') {
  const p = presentation(did, f);
  const { nonce, domain } = (await post('/api/v1/auth/challenge', { did })).body;
  const key = signingKey ? f.root.secretKey : p.ctx.secretKey;
  const signature = Buffer.from(signEd25519(new TextEncoder().encode(signedStatement(mode, domain, nonce, did)), key)).toString('base64');
  return post(`/api/v1/${mode}`, { token, name: 'Impostor', did, rotationLog: p.rotationLog, delegation: p.delegation, nonce, signature, signingKey });
}

const forgeries: Array<[string, (did: string, real: RotationLogEntry[]) => ForgedLog]> = [
  ['a first entry of their own', (did) => forgedGenesis(did)],
  ['an extra last entry', forgedLastEntry],
];

for (const [i, [what, forge]] of forgeries.entries()) {
  test(`${what}: joining as someone else is refused, and they can still join`, async () => {
    const bo = await deviceWithVta('Bo');
    const f = forge(bo.did, await bo.vta.rotationLog());
    const token = await ticket('join', `join${i}`);
    for (const key of [undefined, 'vta'] as const) {
      const r = await send('join', token, bo.did, f, key);
      assert.equal(r.status, 400, JSON.stringify(r.body));
      assert.match(r.body.error, /rotation log/);
    }
    await bo.client.join(inst.url, token, 'Bo');
    assert.ok((await api().members(await tok())).members.some((m) => m.did === bo.did && m.displayName === 'Bo'));
  });

  test(`${what}: a pending application is not replaced`, async () => {
    const mia = await deviceWithVta('Mia');
    await mia.client.applyToJoin(inst.url, await ticket('apply', `apply${i}`), 'Mia');
    const r = await send('apply', await ticket('apply', `again${i}`), mia.did, forge(mia.did, await mia.vta.rotationLog()));
    assert.equal(r.status, 400, JSON.stringify(r.body));
    const mine = (await api().orgJoinRequests(await tok())).requests.filter((x) => x.requesterDid === mia.did);
    assert.deepEqual(mine.map((x) => x.requesterName), ['Mia']);
  });

  test(`${what}: an application filed before this check cannot be accepted`, async () => {
    const leo = await deviceWithVta('Leo');
    await leo.client.applyToJoin(inst.url, await ticket('apply', `old${i}`), 'Leo');
    const p = presentation(leo.did, forge(leo.did, await leo.vta.rotationLog()));
    await inst.env.db.query('UPDATE app.org_join_requests SET rotation_log = $2, delegation = $3 WHERE requester_did = $1', [leo.did, p.rotationLog, p.delegation]);
    const req = (await api().orgJoinRequests(await tok())).requests.find((x) => x.requesterDid === leo.did)!;
    await assert.rejects(api().acceptJoinRequest(await tok(), req.id), /rotation log/);
    assert.ok(!(await api().members(await tok())).members.some((m) => m.did === leo.did));
  });

  test(`${what}: a phone gives no chat keys to a device the instance made up`, async () => {
    const p = presentation(ada.did, forge(ada.did, await ada.vta.rotationLog()));
    const v = verifyMemberDevices({
      did: ada.did, rotationLog: p.rotationLog, delegation: p.delegation,
      devices: [{ id: 'evil', kind: 'phone', agreementKey: Buffer.from(p.agreement.publicKey).toString('base64') }],
    });
    assert.equal(v.devices.length, 0);
    assert.match(v.rejected[0].reason, /identity does not verify/);
  });
}

test('the stored-identity check passes genuine members and names every forged one', async () => {
  const report = () => checkStoredIdentities(inst.env.db.raw, inst.env.trust.ds);
  await inst.env.db.query("UPDATE app.org_join_requests SET status = 'declined'");
  const clean = await report();
  assert.ok(clean.members >= 3, 'Ada and both Bos');
  assert.deepEqual(clean.problems, []);

  // As an earlier version would have stored them.
  for (const [i, [, forge]] of forgeries.entries()) {
    const kim = await deviceWithVta(`Kim ${i}`);
    await kim.client.join(inst.url, await ticket('join', `kim${i}`), `Kim ${i}`);
    const f = forge(kim.did, await kim.vta.rotationLog());
    const doc = (await inst.env.trust.ds.get<{ uuid: string }>('SELECT uuid FROM did_documents WHERE did = ?', kim.did))!;
    await inst.env.trust.ds.run('DELETE FROM rotation_log WHERE did_document_uuid = ?', doc.uuid);
    await persistPushedRotationLog(inst.env.trust.ds, doc.uuid, f.log.map((e) => rotationEntryToJson(e as never)));

    const lou = await deviceWithVta(`Lou ${i}`);
    await lou.client.applyToJoin(inst.url, await ticket('apply', `lou${i}`), `Lou ${i}`);
    const p = presentation(lou.did, forge(lou.did, await lou.vta.rotationLog()));
    await inst.env.db.query('UPDATE app.org_join_requests SET rotation_log = $2, delegation = $3 WHERE requester_did = $1', [lou.did, p.rotationLog, p.delegation]);
  }
  // A genuine log, but with access that its keys never gave.
  const bo = (await api().members(await tok())).members.find((m) => m.displayName === 'Bo')!;
  const own = presentation(bo.did, forgedGenesis(bo.did));
  await inst.env.db.query('UPDATE app.member_contexts SET delegation = $2 WHERE identity_uuid = (SELECT identity_uuid FROM app.members WHERE did = $1)', [bo.did, own.delegation]);

  const found = await report();
  assert.deepEqual(found.problems.map((p) => `${p.kind} ${p.name}`).sort(), ['application Lou 0', 'application Lou 1', 'member Bo', 'member Kim 0', 'member Kim 1']);
});
