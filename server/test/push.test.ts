/** Direct APNs/FCM push sender: JWT plumbing and routing, without a live network. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateKeyPairSync } from 'node:crypto';
import { ApnsFcmPushSender, apnsJwt, fcmOauthJwt, type PushTransport } from '../src/push/apns-fcm.ts';

const dec = (s: string) => JSON.parse(Buffer.from(s, 'base64url').toString('utf8'));

test('apnsJwt is an ES256 JWT with the right kid and issuer', () => {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  const jwt = apnsJwt(pem, 'ABCDEFGHIJ', 'TEAM1234', 1700000000);
  const [h, c] = jwt.split('.');
  assert.deepEqual(dec(h), { alg: 'ES256', kid: 'ABCDEFGHIJ' });
  assert.deepEqual(dec(c), { iss: 'TEAM1234', iat: 1700000000 });
  assert.equal(jwt.split('.').length, 3);
});

test('fcmOauthJwt is an RS256 JWT for the FCM scope', () => {
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const sa = { client_email: 'svc@proj.iam.gserviceaccount.com', private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(), project_id: 'proj' };
  const jwt = fcmOauthJwt(sa, 'https://www.googleapis.com/auth/firebase.messaging', 1700000000);
  const [h, c] = jwt.split('.');
  assert.deepEqual(dec(h), { alg: 'RS256', typ: 'JWT' });
  assert.equal(dec(c).iss, sa.client_email);
  assert.equal(dec(c).scope, 'https://www.googleapis.com/auth/firebase.messaging');
});

test('send routes by platform and sends generic, content-free pushes', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'coactos-push-'));
  const apnsPem = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  const apnsKeyPath = join(dir, 'apns.p8');
  writeFileSync(apnsKeyPath, apnsPem);
  const saKey = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  const saPath = join(dir, 'fcm.json');
  writeFileSync(saPath, JSON.stringify({ client_email: 'svc@proj.iam.gserviceaccount.com', private_key: saKey, project_id: 'proj' }));

  const sent: string[] = [];
  const transport: PushTransport = {
    apns: async (r) => { sent.push(`apns ${r.url} ${r.topic}`); return 200; },
    fcm: async (r) => { sent.push(`fcm ${r.url}`); return 200; },
    oauth: async () => ({ access_token: 'tok', expires_in: 3600 }),
  };
  const sender = new ApnsFcmPushSender(
    { apns: { keyPath: apnsKeyPath, keyId: 'K', teamId: 'T', bundleId: 'org.coactos.sovereign' }, fcm: { serviceAccountPath: saPath } },
    { transport },
  );
  await sender.send([
    { platform: 'apns', to: 'apns-device-token', title: 'Acme Co-op', body: 'You have something new to look at', data: { kind: 'notification', instance: 'org.example.com' } },
    { platform: 'fcm', to: 'fcm-reg-token', title: 'Acme Co-op', body: 'You have something new to look at', data: { kind: 'notification', instance: 'org.example.com' } },
  ]);
  assert.equal(sent.length, 2);
  assert.ok(sent.some((s) => s.includes('/3/device/apns-device-token') && s.includes('org.coactos.sovereign')));
  assert.ok(sent.some((s) => s.includes('/projects/proj/messages:send')));
  rmSync(dir, { recursive: true, force: true });
});

test('APNs environment selects the right endpoint', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'coactos-push-'));
  const pem = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  const keyPath = join(dir, 'apns.p8');
  writeFileSync(keyPath, pem);
  const urls: string[] = [];
  const transport: PushTransport = { apns: async (r) => { urls.push(r.url); return 200; }, fcm: async () => 200, oauth: async () => ({ access_token: 't' }) };
  const base = { keyPath, keyId: 'K', teamId: 'T', bundleId: 'org.coactos.sovereign' };
  await new ApnsFcmPushSender({ apns: { ...base, environment: 'production' } }, { transport }).send([{ platform: 'apns', to: 'tok', title: 't', data: {} }]);
  await new ApnsFcmPushSender({ apns: { ...base, environment: 'sandbox' } }, { transport }).send([{ platform: 'apns', to: 'tok', title: 't', data: {} }]);
  assert.deepEqual(urls.map((u) => new URL(u).host), ['api.push.apple.com', 'api.sandbox.push.apple.com']);
  rmSync(dir, { recursive: true, force: true });
});
