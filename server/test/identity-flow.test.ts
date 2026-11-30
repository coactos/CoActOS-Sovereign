/**
 * Phase 3 exit criteria, end to end over HTTP with the real device stack:
 * invites and joining, sign-in, several devices on one instance, one VTA on
 * several instances, restore on a new device, and the security edges.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { InstanceClient, signedStatement, decodeLog, encodeLog } from '@coactos/client-core';
import { primitives, candidateSigningKeys, buildContextDelegation, rotationKeyPair } from '@coactos/vta-core';
import { deviceWithVta, simulatedDevice } from '../scripts/device-sim.ts';
import { startInstance, type RunningInstance } from './helpers.ts';

let acme: RunningInstance;
let beta: RunningInstance;
let ada: Awaited<ReturnType<typeof deviceWithVta>>;

before(async () => {
  acme = await startInstance('acme.example.com');
  beta = await startInstance('beta.example.com');
  ada = await deviceWithVta('Ada');
  await ada.client.useLink(await acme.setupLink('Acme Co-op'), 'Ada');
});
after(async () => {
  await acme.close();
  await beta.close();
});

async function invite(inst: RunningInstance, admin = ada, opts: { maxUses?: number } = {}) {
  const api = admin.client.client(inst.url);
  return api.createInvite(await admin.client.accessToken(inst.url), opts);
}

const b64sig = (secret: Uint8Array, text: string) =>
  Buffer.from(primitives.signEd25519(new TextEncoder().encode(text), secret)).toString('base64');

test('two people join one instance by invite, sign in, and see each other', async () => {
  const inv = await invite(acme, ada, { maxUses: 2 });
  const info = await new InstanceClient(acme.url).inviteInfo(inv.token);
  assert.equal(info.orgName, 'Acme Co-op');

  const grace = await deviceWithVta('Grace Hopper');
  const alan = await deviceWithVta('Alan Turing');
  assert.equal((await grace.client.useLink(inv.joinUrl, 'Grace Hopper')).role, 'member');
  assert.equal((await alan.client.useLink(inv.joinUrl, 'Alan Turing')).orgName, 'Acme Co-op');

  const token = await grace.client.accessToken(acme.url);
  const me = await grace.client.client(acme.url).me(token);
  assert.deepEqual([me.displayName, me.isOrgAdmin], ['Grace Hopper', false]);
  const { members } = await grace.client.client(acme.url).members(token);
  assert.deepEqual(members.map((m) => m.displayName), ['Ada', 'Grace Hopper', 'Alan Turing']);

  // The invite is now used up; members cannot invite; joining twice is refused.
  const late = await deviceWithVta('Late');
  await assert.rejects(late.client.useLink(inv.joinUrl, 'Late'), (e: { status: number }) => e.status === 404);
  await assert.rejects(grace.client.client(acme.url).createInvite(token), (e: { status: number }) => e.status === 403);
  const again = await invite(acme);
  await assert.rejects(grace.client.useLink(again.joinUrl, 'Grace'), (e: { status: number }) => e.status === 409);

  // Trust DB: joined members are active VTN members with no private keys held.
  const n = await acme.env.trust.ds.get<{ n: number }>(
    "SELECT count(*) AS n FROM memberships WHERE role = 'member' AND status = 'active'");
  assert.equal(n!.n, 2);
});

test('one VTA belongs to two organizations on two instances', async () => {
  await ada.client.useLink(await beta.setupLink('Beta Collective'), 'Ada');
  const inA = await ada.client.client(acme.url).me(await ada.client.accessToken(acme.url));
  const inB = await ada.client.client(beta.url).me(await ada.client.accessToken(beta.url));
  assert.equal(inA.did, inB.did);
  assert.deepEqual([inA.org.name, inB.org.name], ['Acme Co-op', 'Beta Collective']);

  // A token from one instance is worthless at the other.
  const tokenA = await ada.client.accessToken(acme.url);
  await assert.rejects(new InstanceClient(beta.url).me(tokenA), (e: { status: number }) => e.status === 401);
});

test('a new device restores the VTA from the recovery phrase and signs in without re-joining', async () => {
  const api = new InstanceClient(acme.url);
  const [key0] = await candidateSigningKeys(ada.mnemonic, 1);
  const { did } = await api.lookupByKey(Buffer.from(key0).toString('base64'));
  assert.equal(did, ada.did);
  const { rotationLog } = await api.didLog(did);

  const phone2 = await simulatedDevice();
  await phone2.vta.restoreFromSeedPhrase(ada.mnemonic, did, decodeLog(rotationLog), 'Ada');
  const me = await phone2.client.client(acme.url).me(await phone2.client.accessToken(acme.url));
  assert.equal(me.did, ada.did);
  assert.equal(me.isOrgAdmin, true);
});

test('sign-in challenges are single-use and bound to the DID that asked', async () => {
  const api = new InstanceClient(acme.url);
  const ctx = await ada.vta.provisionContext('coactos');
  const ch = await api.challenge(ada.did);
  const sig = b64sig(ctx.signingKeyPair.secretKey, signedStatement('login', ch.domain, ch.nonce, ada.did));
  await api.login({ did: ada.did, nonce: ch.nonce, signature: sig });
  await assert.rejects(api.login({ did: ada.did, nonce: ch.nonce, signature: sig }), (e: { status: number }) => e.status === 401, 'replay');

  const grace = await deviceWithVta('Grace2');
  const ch2 = await api.challenge(grace.did);
  await assert.rejects(
    api.login({ did: ada.did, nonce: ch2.nonce, signature: b64sig(ctx.signingKeyPair.secretKey, signedStatement('login', ch2.domain, ch2.nonce, ada.did)) }),
    (e: { status: number }) => e.status === 401, 'nonce issued to another DID',
  );

  // A signature over a join statement cannot be used to sign in (purpose binding).
  const ch3 = await api.challenge(ada.did);
  await assert.rejects(
    api.login({ did: ada.did, nonce: ch3.nonce, signature: b64sig(ctx.signingKeyPair.secretKey, signedStatement('join', ch3.domain, ch3.nonce, ada.did)) }),
    (e: { status: number }) => e.status === 401,
  );
  // Signing with the VTA root key instead of the context key is also refused.
  const ch4 = await api.challenge(ada.did);
  const rootSeed = new Uint8Array(Buffer.from(ada.secrets.get('vta.rootSeed')!, 'base64'));
  await assert.rejects(
    api.login({ did: ada.did, nonce: ch4.nonce, signature: b64sig(rotationKeyPair(rootSeed, 0).secretKey, signedStatement('login', ch4.domain, ch4.nonce, ada.did)) }),
    (e: { status: number }) => e.status === 401,
  );
});

test('CORS: the instance reflects the requesting origin', async () => {
  const res = await fetch(`${acme.url}/healthz`, { headers: { Origin: 'capacitor://localhost' } });
  assert.equal(res.headers.get('access-control-allow-origin'), 'capacitor://localhost');
});

test('a member signs in with the VTA root key in the stack-agent model', async () => {
  const api = new InstanceClient(acme.url);
  const rootSeed = new Uint8Array(Buffer.from(ada.secrets.get('vta.rootSeed')!, 'base64'));
  const ch = await api.challenge(ada.did);
  const sig = b64sig(rotationKeyPair(rootSeed, 0).secretKey, signedStatement('login', ch.domain, ch.nonce, ada.did));
  const { accessToken } = await api.login({ did: ada.did, nonce: ch.nonce, signature: sig, signingKey: 'vta' });
  const me = await api.me(accessToken);
  assert.equal(me.did, ada.did);
  assert.equal(me.signedInWith, 'coactos-key');
});

test('non-members cannot sign in; a delegation not from the current root key is refused', async () => {
  const stranger = await deviceWithVta('Stranger');
  await assert.rejects(stranger.client.accessToken(acme.url), (e: { status: number }) => e.status === 403);

  const inv = await invite(acme);
  const eve = await deviceWithVta('Eve');
  const ctx = await eve.vta.provisionContext('coactos');
  const rootSeed = new Uint8Array(Buffer.from(eve.secrets.get('vta.rootSeed')!, 'base64'));
  const forged = buildContextDelegation({
    vtaDid: eve.did, rootSecretKey: rotationKeyPair(rootSeed, 0).secretKey, rootKeyVersion: 1, contextId: 'coactos',
    contextSigningPublicKey: ctx.signingKeyPair.publicKey, contextAgreementPublicKey: ctx.agreementKeyPair.publicKey,
    validUntil: Math.floor(Date.now() / 1000) + 3600,
  });
  const api = new InstanceClient(acme.url);
  const ch = await api.challenge(eve.did);
  await assert.rejects(api.join({
    token: inv.token, name: 'Eve', did: eve.did, rotationLog: encodeLog(await eve.vta.rotationLog()), delegation: forged,
    nonce: ch.nonce, signature: b64sig(ctx.signingKeyPair.secretKey, signedStatement('join', ch.domain, ch.nonce, eve.did)),
  }), (e: { status: number; message: string }) => e.status === 400 && /current root key/.test(e.message));
});

test('revoking a member’s CoActOS context ends sign-in and invalidates live tokens', async () => {
  const inv = await invite(acme);
  const bob = await deviceWithVta('Bob');
  await bob.client.useLink(inv.joinUrl, 'Bob');
  const token = await bob.client.accessToken(acme.url);
  await acme.env.db.query("UPDATE app.member_contexts SET revoked_at = now() WHERE identity_uuid = (SELECT identity_uuid FROM app.members WHERE display_name = 'Bob')");
  await assert.rejects(bob.client.client(acme.url).me(token), (e: { status: number }) => e.status === 401);
  bob.client.forgetTokens();
  await assert.rejects(bob.client.accessToken(acme.url), (e: { status: number }) => e.status === 401);
});

test('the instance serves members’ rotation logs, which verify on their own', async () => {
  const { rotationLog } = await new InstanceClient(acme.url).didLog(ada.did);
  const local = await ada.vta.rotationLog();
  assert.deepEqual(rotationLog, encodeLog(local));
  const res = await fetch(`${acme.url}/api/v1/did/${encodeURIComponent('did:scid:vh:1:unknown')}/log`);
  assert.equal(res.status, 404);
});

test('unauthenticated auth endpoints are rate-limited per IP', async () => {
  const tight = await startInstance('tight.example.com', { authRequestsPerMinute: 3 });
  try {
    const api = new InstanceClient(tight.url);
    const codes: number[] = [];
    for (let i = 0; i < 5; i++) {
      codes.push(await api.challenge('did:scid:vh:1:abc').then(() => 200, (e: { status: number }) => e.status));
    }
    assert.deepEqual(codes, [200, 200, 200, 429, 429]);
  } finally {
    await tight.close();
  }
});
test('a founding admin sets up an instance with the VTA root key (no delegation)', async () => {
  const gamma = await startInstance('gamma.example.com');
  try {
    const enrollUrl = await gamma.setupLink('Gamma Co-op');
    const token = new URL(enrollUrl).searchParams.get('token')!;
    const api = new InstanceClient(gamma.url);
    const ch = await api.setupChallenge(token);
    assert.equal(ch.orgName, 'Gamma Co-op');

    const dana = await deviceWithVta('Dana');
    const rootSeed = new Uint8Array(Buffer.from(dana.secrets.get('vta.rootSeed')!, 'base64'));
    const rootKey = rotationKeyPair(rootSeed, 0).secretKey;
    const sig = b64sig(rootKey, signedStatement('setup', ch.domain, ch.nonce, dana.did));
    const out = await api.setupEnroll({
      token, name: 'Dana', did: dana.did,
      rotationLog: encodeLog(await dana.vta.rotationLog()),
      signature: sig, signingKey: 'vta',
    });
    assert.equal(out.orgName, 'Gamma Co-op');
    assert.equal(out.adminDid, dana.did);

    // The founding admin is now an org admin and signs in with the VTA key.
    const ch2 = await api.challenge(dana.did);
    const sig2 = b64sig(rootKey, signedStatement('login', ch2.domain, ch2.nonce, dana.did));
    const { accessToken } = await api.login({ did: dana.did, nonce: ch2.nonce, signature: sig2, signingKey: 'vta' });
    const me = await api.me(accessToken);
    assert.equal(me.did, dana.did);
    assert.equal(me.isOrgAdmin, true);
  } finally {
    await gamma.close();
  }
});

test('a person joins an organization by invite with the VTA root key (no delegation)', async () => {
  const inv = await invite(acme, ada, { maxUses: 1 });
  const carol = await deviceWithVta('Carol');
  const api = new InstanceClient(acme.url);
  const rootSeed = new Uint8Array(Buffer.from(carol.secrets.get('vta.rootSeed')!, 'base64'));
  const rootKey = rotationKeyPair(rootSeed, 0).secretKey;

  const ch = await api.challenge(carol.did);
  const sig = b64sig(rootKey, signedStatement('join', ch.domain, ch.nonce, carol.did));
  const joined = await api.join({
    token: inv.token, name: 'Carol', did: carol.did,
    rotationLog: encodeLog(await carol.vta.rotationLog()),
    nonce: ch.nonce, signature: sig, signingKey: 'vta',
  });
  assert.equal(joined.orgName, 'Acme Co-op');

  // Carol signs in with the VTA key and shows up as a plain member.
  const ch2 = await api.challenge(carol.did);
  const sig2 = b64sig(rootKey, signedStatement('login', ch2.domain, ch2.nonce, carol.did));
  const { accessToken } = await api.login({ did: carol.did, nonce: ch2.nonce, signature: sig2, signingKey: 'vta' });
  const me = await api.me(accessToken);
  assert.equal(me.displayName, 'Carol');
  assert.equal(me.isOrgAdmin, false);
});
