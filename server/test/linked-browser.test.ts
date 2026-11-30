/** Linked browsers: a laptop browser signs in on the web by scanning with the phone. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { ed25519, x25519 } from '@noble/curves/ed25519.js';
import { LinkedBrowserClient, InstanceClient, parseCoactosLink, type BrowserSigner, type LinkStore } from '@coactos/client-core';
import { buildContextDelegation } from '@coactos/vta-core';
import { deviceWithVta } from '../scripts/device-sim.ts';
import { startInstance, type RunningInstance } from './helpers.ts';

let inst: RunningInstance;
let phone: Awaited<ReturnType<typeof deviceWithVta>>;

before(async () => {
  inst = await startInstance('acme.example.com');
  phone = await deviceWithVta('Ada');
  await phone.client.useLink(await inst.setupLink('Acme Co-op'), 'Ada');
});
after(async () => { await inst.close(); });

/** Stand-in for the web app's non-extractable WebCrypto key and IndexedDB link store. */
function browser() {
  const secret = ed25519.utils.randomSecretKey();
  const signer: BrowserSigner = { publicKey: ed25519.getPublicKey(secret), sign: async (d) => ed25519.sign(d, secret) };
  // Its chat (key-agreement) key: the VTA's delegation names it, so a browser without one cannot link.
  const chatKey = x25519.getPublicKey(x25519.utils.randomSecretKey());
  let link: { deviceId: string; did: string } | null = null;
  const store: LinkStore = { get: async () => link, set: async (v) => { link = v; }, clear: async () => { link = null; } };
  return { client: new LinkedBrowserClient(inst.url, signer, store), store: () => link, chatKey };
}

const status = (e: { status?: number }) => e.status;

test('a browser is linked by the phone and then signs in on its own', async () => {
  const b = browser();
  const start = await b.client.startLink('Chrome on MacBook', b.chatKey);
  const link = parseCoactosLink(start.linkUrl);
  assert.equal(link.kind, 'link');

  // The phone sees the same fingerprint the browser shows.
  assert.equal((await new InstanceClient(inst.url).linkSession(link.token)).fingerprint, start.fingerprint);
  const approved = await phone.client.approveLink(link.instance, link.token);
  assert.equal(approved.label, 'Chrome on MacBook');

  const linked = await b.client.waitForApproval(start.sessionId, { intervalMs: 10 });
  assert.equal(linked.did, phone.did);
  const me = await b.client.api.me(await b.client.accessToken());
  assert.deepEqual([me.displayName, me.signedInWith, me.isOrgAdmin], ['Ada', 'linked-browser', true]);
});

test('only the phone can approve links; a linked browser cannot link another browser', async () => {
  const first = browser();
  const s1 = await first.client.startLink('Firefox', first.chatKey);
  await phone.client.approveLink(inst.url, s1.sessionId);
  await first.client.waitForApproval(s1.sessionId, { intervalMs: 10 });

  const second = browser();
  const s2 = await second.client.startLink('Safari', second.chatKey);
  await assert.rejects(first.client.api.approveLink(await first.client.accessToken(), s2.sessionId, { delegation: {} }), (e) => status(e as never) === 403);
});

test('an approval must be a delegation signed by the member’s VTA root key', async () => {
  const b = browser();
  const s = await b.client.startLink('Edge', b.chatKey);
  // A well-formed DelegationCredential whose proof is NOT the member's root key.
  const forged = buildContextDelegation({
    vtaDid: phone.did,
    rootSecretKey: ed25519.utils.randomSecretKey(),
    rootKeyVersion: 0,
    contextId: 'coactos',
    contextSigningPublicKey: ed25519.getPublicKey(ed25519.utils.randomSecretKey()),
    contextAgreementPublicKey: b.chatKey,
    validUntil: Math.floor(Date.now() / 1000) + 3600,
  });
  await assert.rejects(
    new InstanceClient(inst.url).approveLink(await phone.client.accessToken(inst.url), s.sessionId, { delegation: forged }),
    (e) => status(e as never) === 400,
  );
});

test('expired link requests cannot be approved', async () => {
  const b = browser();
  const s = await b.client.startLink('Old tab', b.chatKey);
  await inst.env.db.query("UPDATE app.link_sessions SET expires_at = now() - interval '1 minute' WHERE id = $1", [s.sessionId]);
  await assert.rejects(phone.client.approveLink(inst.url, s.sessionId), /expired/);
});

test('the phone lists linked browsers and revoking one ends its access at once', async () => {
  const b = browser();
  const s = await b.client.startLink('Work laptop', b.chatKey);
  await phone.client.approveLink(inst.url, s.sessionId);
  await b.client.waitForApproval(s.sessionId, { intervalMs: 10 });
  const liveToken = await b.client.accessToken();

  const api = phone.client.client(inst.url);
  const { devices } = await api.devices(await phone.client.accessToken(inst.url));
  const d = devices.find((x) => x.label === 'Work laptop')!;
  assert.equal(d.active, true);
  await api.revokeDevice(await phone.client.accessToken(inst.url), d.id);

  await assert.rejects(b.client.api.me(liveToken), (e) => status(e as never) === 401, 'live token dies');
  const fresh = new LinkedBrowserClient(inst.url, { publicKey: new Uint8Array(32), sign: async () => new Uint8Array(64) }, {
    get: async () => b.store(), set: async () => {}, clear: async () => {},
  });
  await assert.rejects(fresh.accessToken(), (e) => status(e as never) === 401, 'cannot sign in again');
});

test('revoking the phone’s CoActOS access also cuts off its linked browsers', async () => {
  const bob = await deviceWithVta('Bob');
  const inv = await phone.client.client(inst.url).createInvite(await phone.client.accessToken(inst.url));
  await bob.client.useLink(inv.joinUrl, 'Bob');
  const b = browser();
  const s = await b.client.startLink('Bob’s laptop', b.chatKey);
  await bob.client.approveLink(inst.url, s.sessionId);
  await b.client.waitForApproval(s.sessionId, { intervalMs: 10 });
  await b.client.accessToken();

  await inst.env.db.query("UPDATE app.member_contexts SET revoked_at = now() WHERE identity_uuid = (SELECT identity_uuid FROM app.members WHERE display_name = 'Bob')");
  const again = new LinkedBrowserClient(inst.url, { publicKey: new Uint8Array(32), sign: async () => new Uint8Array(64) }, {
    get: async () => b.store(), set: async () => {}, clear: async () => {},
  });
  await assert.rejects(again.accessToken(), (e) => status(e as never) === 401);
});

test('members can edit their display name and view each other’s profiles', async () => {
  const api = phone.client.client(inst.url);
  const token = await phone.client.accessToken(inst.url);
  assert.equal((await api.updateProfile(token, { displayName: 'Ada L.' })).displayName, 'Ada L.');
  assert.equal((await api.member(token, phone.did)).displayName, 'Ada L.');
  await assert.rejects(api.updateProfile(token, { displayName: '   ' }), (e) => status(e as never) === 400);
  await assert.rejects(api.member(token, 'did:scid:vh:1:nobody'), (e) => status(e as never) === 404);
});

test('a browser can be linked again after being signed out', async () => {
  const b = browser();
  const s1 = await b.client.startLink('Home laptop', b.chatKey);
  await phone.client.approveLink(inst.url, s1.sessionId);
  await b.client.waitForApproval(s1.sessionId, { intervalMs: 10 });
  await b.client.unlink();

  const s2 = await b.client.startLink('Home laptop', b.chatKey);
  assert.equal(s2.fingerprint, s1.fingerprint, 'same browser key');
  await phone.client.approveLink(inst.url, s2.sessionId);
  await b.client.waitForApproval(s2.sessionId, { intervalMs: 10 });
  assert.equal((await b.client.api.me(await b.client.accessToken())).signedInWith, 'linked-browser');
});
