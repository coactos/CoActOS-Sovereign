/** Org membership credentials (VMCs): issued at setup and join, verifiable, revocable, backfilled. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { verifyDtgProof } from '@p2p-trust-stack/core/services/dtg-credential.js';
import { resolveDidPeer4 } from '@p2p-trust-stack/core/did/resolve.js';
import { extractEd25519PublicKey } from '@p2p-trust-stack/core/relationship/key-extract.js';
import * as identitiesRepo from '@p2p-trust-stack/core/db/repositories/identities-repo.js';
import { backfillOrgCredentials, isRevoked, removeWithRevocation } from '../src/trust/membership-credentials.ts';
import { readSecret } from '../src/secrets.ts';
import { deviceWithVta } from '../scripts/device-sim.ts';
import { startInstance, type RunningInstance } from './helpers.ts';

let inst: RunningInstance;
let ada: Awaited<ReturnType<typeof deviceWithVta>>;
let grace: Awaited<ReturnType<typeof deviceWithVta>>;
let vtnDid: string;

before(async () => {
  inst = await startInstance('vmc.example.com');
  ada = await deviceWithVta('Ada');
  await ada.client.useLink(await inst.setupLink('Acme Co-op'), 'Ada');
  const api = ada.client.client(inst.url);
  grace = await deviceWithVta('Grace');
  await grace.client.useLink((await api.createInvite(await ada.client.accessToken(inst.url))).joinUrl, 'Grace');
  vtnDid = (await api.info()).vtnDid!;
});
after(async () => { await inst.close(); });

async function myVmcs(d: typeof ada) {
  const res = await fetch(`${inst.url}/api/v1/me/credentials`, { headers: { authorization: `Bearer ${await d.client.accessToken(inst.url)}` } });
  return (await res.json()).credentials as Array<{ revoked: boolean; vc: any }>;
}

test('the founding admin and a joined member each hold one verifiable org VMC', async () => {
  for (const [d, role] of [[ada, 'founding_admin'], [grace, 'member']] as const) {
    const creds = await myVmcs(d);
    assert.equal(creds.length, 1);
    const { vc, revoked } = creds[0];
    assert.equal(revoked, false);
    assert.ok(vc.type.includes('MembershipCredential'));
    assert.equal(vc.credentialSubject.id, d.did);
    assert.equal(vc.credentialSubject.memberOf, vtnDid);
    assert.equal(vc.credentialSubject.membershipRole, role);
    assert.ok(Number.isInteger(vc.credentialSubject.credentialStatus.statusListIndex));
    assert.ok(vc.credentialSubject.credentialStatus.statusListIndex >= 4, 'never a pre-flipped decoy slot');
    // Anyone can verify it: the issuer is a did:peer:4 whose key is in the DID itself.
    const issuerKey = extractEd25519PublicKey(resolveDidPeer4(vc.issuer));
    assert.ok(verifyDtgProof(vc, issuerKey), 'VMC proof verifies against the issuer DID');
    assert.ok(!verifyDtgProof({ ...vc, credentialSubject: { ...vc.credentialSubject, membershipRole: 'admin' } }, issuerKey), 'tamper rejected');
  }
});

test('removing a member revokes their VMC through the status list', async () => {
  const eve = await deviceWithVta('Eve');
  const api = ada.client.client(inst.url);
  await eve.client.useLink((await api.createInvite(await ada.client.accessToken(inst.url))).joinUrl, 'Eve');
  const { ds } = inst.env.trust;
  const vtn = await identitiesRepo.findByRealDid(ds, vtnDid);
  const member = await identitiesRepo.findByRealDid(ds, eve.did);
  const credUuid = (await ds.get<{ membership_credential_uuid: string }>(
    'SELECT membership_credential_uuid FROM memberships WHERE member_identity_uuid = ? AND community_identity_uuid = ?', member!.uuid, vtn!.uuid))!.membership_credential_uuid;
  assert.equal(await isRevoked(ds, credUuid), false);

  await ds.transaction((tx) => removeWithRevocation(tx, { community: vtn!, member: member!, reason: 'left the organization' }));
  assert.equal(await isRevoked(ds, credUuid), true);
  await assert.rejects(eve.client.client(inst.url).me(await eve.client.accessToken(inst.url)), /no longer a member/, 'the credential decides, though the app still lists her');
});

test('members without a VMC (from before VMCs existed) get one at startup', async () => {
  const { ds } = inst.env.trust;
  await ds.run("UPDATE memberships SET membership_credential_uuid = NULL WHERE member_identity_uuid = (SELECT uuid FROM identities WHERE name = 'Grace')");
  const vtnUuid = (await inst.env.db.query('SELECT vtn_identity_uuid FROM app.instance')).rows[0].vtn_identity_uuid;
  const n = await ds.transaction((tx) => backfillOrgCredentials(tx, vtnUuid, readSecret(inst.env.secretsDir, 'community_key_secret')));
  assert.equal(n, 1);
  assert.equal(await ds.transaction((tx) => backfillOrgCredentials(tx, vtnUuid, readSecret(inst.env.secretsDir, 'community_key_secret'))), 0, 'idempotent');
  const creds = await myVmcs(grace);
  assert.equal(creds.filter((c) => !c.revoked).length, 2, 'old credential row kept, new one issued');
});

test('members keep their VMCs on their own device, and revocations reach that copy', async () => {
  const rita = await deviceWithVta('Rita');
  const api = ada.client.client(inst.url);
  await rita.client.useLink((await api.createInvite(await ada.client.accessToken(inst.url))).joinUrl, 'Rita');
  assert.deepEqual(await rita.client.syncCredentials(inst.url), { held: 1, revoked: 0 });
  const held = await rita.vta.listCredentials();
  assert.equal(held.length, 1);
  assert.deepEqual([held[0].memberOf, held[0].role, held[0].status], [vtnDid, 'member', 'issued']);
  assert.equal((await rita.client.syncCredentials(inst.url)).held, 1, 'sync is idempotent');
  assert.equal((await rita.vta.listCredentials()).length, 1);

  const { registry } = inst.app as unknown as { registry: { setAdmin(i: object): Promise<void> } };
  const who = { did: rita.did, name: 'Rita' };
  await registry.setAdmin({ circleId: null, identityUuid: (await api.me(await rita.client.accessToken(inst.url))).identityUuid, member: who, admin: true, by: null });
  await rita.client.syncCredentials(inst.url);
  assert.deepEqual((await rita.vta.listCredentials()).map((c) => [c.role, c.status]).sort(), [['admin', 'issued'], ['member', 'revoked']]);
});

test('a device refuses credentials that are forged or issued to someone else', async () => {
  const [mine] = await myVmcs(grace);
  await assert.rejects(ada.vta.saveMembershipCredential(mine.vc, 'issued'), /someone else/);
  const forged = { ...mine.vc, credentialSubject: { ...mine.vc.credentialSubject, membershipRole: 'founding_admin' } };
  await assert.rejects(grace.vta.saveMembershipCredential(forged, 'issued'), /does not verify/);
});
