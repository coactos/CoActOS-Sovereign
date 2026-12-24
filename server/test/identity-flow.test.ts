/**
 * Phase 3 exit criteria, end to end over HTTP with the real device stack:
 * invites and joining, sign-in, several devices on one instance, one VTA on
 * several instances, restore on a new device, and the security edges.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { InstanceClient, signedStatement, decodeLog, encodeLog } from '@coactos/client-core';
import { primitives, buildContextDelegation, rotationKeyPair } from '@coactos/vta-core';
import { deviceWithVta, simulatedDevice } from '../scripts/device-sim.ts';
import { proveAndRestore, startInstance, type RunningInstance } from './helpers.ts';

let acme: RunningInstance;
let beta: RunningInstance;
let ada: Awaited<ReturnType<typeof deviceWithVta>>;

before(async () => {
  acme = await startInstance('acme.example.com', { authRequestsPerMinute: 100_000 });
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
  const { did, rotationLog } = await proveAndRestore(acme, ada.mnemonic);
  assert.equal(did, ada.did);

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
  await assert.rejects(stranger.client.accessToken(acme.url), (e: { status: number }) => e.status === 401);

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

test('the instance serves members’ rotation logs to signed-in members', async () => {
  const token = await ada.client.accessToken(acme.url);
  const { rotationLog } = await new InstanceClient(acme.url).didLog(token, ada.did);
  const local = await ada.vta.rotationLog();
  assert.deepEqual(rotationLog, encodeLog(local));
  const get = async (did: string, headers = {}) => {
    const r = await fetch(`${acme.url}/api/v1/did/${encodeURIComponent(did)}/log`, { headers });
    return [r.status, await r.text()];
  };
  const unknown = 'did:scid:vh:1:unknown';
  assert.equal((await get(unknown, { authorization: `Bearer ${token}` }))[0], 404);
  assert.equal((await get(ada.did))[0], 401);
  assert.deepEqual(await get(ada.did), await get(unknown), 'signed out, every DID gets the same answer');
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

test('until a signature is proven, sign-in answers the same for any DID', async () => {
  const inv = await invite(acme, ada, { maxUses: 2 });
  const [member, revoked, stranger] = await Promise.all(['Mia', 'Rex', 'Sol'].map((n) => deviceWithVta(n)));
  await member.client.useLink(inv.joinUrl, 'Mia');
  await revoked.client.useLink(inv.joinUrl, 'Rex');
  await acme.env.db.query('UPDATE app.member_contexts SET revoked_at = now() WHERE identity_uuid = (SELECT identity_uuid FROM app.members WHERE did = $1)', [revoked.did]);
  const wrong = (await stranger.vta.provisionContext('coactos')).signingKeyPair.secretKey;
  const login = async (did: string, extra: Record<string, unknown>, secret = wrong) => {
    const ch = await new InstanceClient(acme.url).challenge(did);
    const r = await fetch(`${acme.url}/api/v1/auth/login`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ did, nonce: ch.nonce, signature: b64sig(secret, signedStatement('login', ch.domain, ch.nonce, did)), ...extra }),
    });
    return { status: r.status, body: await r.text() };
  };
  const real = (await member.vta.provisionContext('coactos')).delegation;
  const ways: Array<Record<string, unknown>> = [
    {}, { signingKey: 'vta' }, { deviceId: 'nope' }, { delegation: { any: 'thing' } }, { delegation: null }, { delegation: real },
    { nonce: 'made-up' }, { signature: 'short' }, { signature: 7 }, { deviceId: 7 },
  ];
  for (const way of ways) {
    const expected = await login(stranger.did, way);
    assert.ok(expected.status === 401 || expected.status === 400, JSON.stringify(way));
    for (const d of [member, revoked]) assert.deepEqual(await login(d.did, way), expected, JSON.stringify(way));
  }
  // A failed try with someone's real delegation changes nothing for them.
  assert.ok(await member.client.accessToken(acme.url));

  // The holder of the key is told what is wrong.
  const own = (await revoked.vta.provisionContext('coactos')).signingKeyPair.secretKey;
  assert.match((await login(revoked.did, {}, own)).body, /has been revoked/);
  const good = (await member.vta.provisionContext('coactos')).signingKeyPair.secretKey;
  assert.match((await login(member.did, { delegation: { any: 'thing' } }, good)).body, /delegation|root key/i);
  await acme.env.db.query("UPDATE app.member_contexts SET valid_until = to_timestamp(1) WHERE identity_uuid = (SELECT identity_uuid FROM app.members WHERE did = $1)", [member.did]);
  assert.match((await login(member.did, {}, good)).body, /has expired/);
  assert.equal((await login(member.did, { delegation: real }, good)).status, 200, 'a fresh delegation renews');
});

test('a phone signs nothing for a server that passes on another organization’s challenge', async () => {
  const sent: string[] = [];
  /** `address` answers with whatever Acme says; at its own address Acme is just itself. */
  const via = (address: string): typeof fetch => async (url, init) => {
    const path = String(url).slice(address.length);
    sent.push(path);
    return fetch(`${acme.url}${path}`, init);
  };
  const inv = await invite(acme);
  const go = async (address: string) => {
    const phone = await simulatedDevice({ fetch: via(address) });
    await phone.vta.restoreFromSeedPhrase(ada.mnemonic, ada.did, await ada.vta.rotationLog(), 'Ada');
    return phone.client;
  };
  const other = 'https://other.example.com';
  const client = await go(other);
  const refused = /answers for another address, acme\.example\.com/;
  await assert.rejects(client.accessToken(other), refused);
  await assert.rejects(client.join(other, inv.token, 'Ada'), refused);
  await assert.rejects(client.applyToJoin(other, 't', 'Ada'), refused);
  assert.deepEqual([...new Set(sent)], ['/api/v1/auth/challenge'], 'nothing signed was sent');

  const real = 'https://acme.example.com';
  assert.ok(await (await go(real)).accessToken(real), 'the organization’s own address works');
});
