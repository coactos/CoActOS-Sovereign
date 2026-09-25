/** Linked browsers: a laptop browser signs in on the web by scanning with the phone. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { ed25519 } from '@noble/curves/ed25519.js';
import { LinkedBrowserClient, InstanceClient, parseCoactosLink, type BrowserSigner, type LinkStore } from '@coactos/client-core';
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
  let link: { deviceId: string; did: string } | null = null;
  const store: LinkStore = { get: async () => link, set: async (v) => { link = v; }, clear: async () => { link = null; } };
  return { client: new LinkedBrowserClient(inst.url, signer, store), store: () => link };
}

const status = (e: { status?: number }) => e.status;

test('a browser is linked by the phone and then signs in on its own', async () => {
  const b = browser();
  const start = await b.client.startLink('Chrome on MacBook');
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
  const s1 = await first.client.startLink('Firefox');
  await phone.client.approveLink(inst.url, s1.sessionId);
  await first.client.waitForApproval(s1.sessionId, { intervalMs: 10 });

  const second = browser();
  const s2 = await second.client.startLink('Safari');
  await assert.rejects(first.client.api.approveLink(await first.client.accessToken(), s2.sessionId, 'x'), (e) => status(e as never) === 403);
});

test('an approval must be signed by the member’s CoActOS key', async () => {
  const b = browser();
  const s = await b.client.startLink('Edge');
  const forged = Buffer.from(ed25519.sign(new Uint8Array(32), ed25519.utils.randomSecretKey())).toString('base64');
  await assert.rejects(new InstanceClient(inst.url).approveLink(await phone.client.accessToken(inst.url), s.sessionId, forged),
    (e) => status(e as never) === 401);
});

test('expired link requests cannot be approved', async () => {
  const b = browser();
  const s = await b.client.startLink('Old tab');
  await inst.env.db.query("UPDATE app.link_sessions SET expires_at = now() - interval '1 minute' WHERE id = $1", [s.sessionId]);
  await assert.rejects(phone.client.approveLink(inst.url, s.sessionId), /expired/);
});

test('the phone lists linked browsers and revoking one ends its access at once', async () => {
  const b = browser();
  const s = await b.client.startLink('Work laptop');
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
  const s = await b.client.startLink('Bob’s laptop');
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
  const s1 = await b.client.startLink('Home laptop');
  await phone.client.approveLink(inst.url, s1.sessionId);
  await b.client.waitForApproval(s1.sessionId, { intervalMs: 10 });
  await b.client.unlink();

  const s2 = await b.client.startLink('Home laptop');
  assert.equal(s2.fingerprint, s1.fingerprint, 'same browser key');
  await phone.client.approveLink(inst.url, s2.sessionId);
  await b.client.waitForApproval(s2.sessionId, { intervalMs: 10 });
  assert.equal((await b.client.api.me(await b.client.accessToken())).signedInWith, 'linked-browser');
});
