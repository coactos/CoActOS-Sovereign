/** The master key in Google Cloud KMS, against a stand-in that checks what Google checks. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { createVerify, generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { googleMasterKey } from '../src/google-kms.ts';
import { newKey, open, seal } from '../src/keys.ts';

const KEY = 'projects/p-1/locations/us-west1/keyRings/agents/cryptoKeys/master';
const dir = mkdtempSync(join(tmpdir(), 'coactos-kms-'));
const file = join(dir, 'google.json');
const pair = generateKeyPairSync('rsa', { modulusLength: 2048, publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } });
const inside = newKey();
let server: Server;
let api: string;
let seen: Array<{ path: string; claims: any; body: any }> = [];
let trouble: Array<number | 'drop' | 'garble'> = [];

before(async () => {
  writeFileSync(file, JSON.stringify({ type: 'service_account', client_email: 'agents@p-1.iam.gserviceaccount.com', private_key_id: 'kid-1', private_key: pair.privateKey }));
  server = createServer((req, res) => {
    let text = '';
    req.on('data', (d) => { text += d; });
    req.on('end', () => {
      const say = (status: number, body: object) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
      const next = trouble.shift();
      if (next === 'drop') return void req.socket.destroy();
      if (typeof next === 'number') return void say(next, { error: { code: next, message: 'Not now.' } });
      const [h, c, s] = req.headers.authorization!.replace('Bearer ', '').split('.');
      const read = (x: string) => JSON.parse(Buffer.from(x, 'base64url').toString());
      if (read(h).kid !== 'kid-1' || read(h).alg !== 'RS256' || !createVerify('RSA-SHA256').update(`${h}.${c}`).verify(pair.publicKey, s, 'base64url')) return void say(401, { error: { message: 'Bad sign-in.' } });
      const body = JSON.parse(text);
      seen.push({ path: req.url!, claims: read(c), body });
      const about = Buffer.from(body.additionalAuthenticatedData, 'base64').toString();
      if (req.url!.endsWith(':encrypt')) {
        const plain = Buffer.from(body.plaintext, 'base64');
        if (next === 'garble') plain[0] ^= 1;
        return void say(200, { name: KEY, ciphertext: seal(inside, plain, about).toString('base64') });
      }
      try { say(200, { plaintext: open(inside, Buffer.from(body.ciphertext, 'base64'), about).toString('base64') }); } catch { say(400, { error: { message: 'Decryption failed: verify that \'name\' refers to the correct CryptoKey.' } }); }
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  api = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
});
after(async () => { server.closeAllConnections(); await new Promise((r) => server.close(r)); rmSync(dir, { recursive: true, force: true }); });

test('a key is sealed for one agent, and opens only for that agent', async () => {
  const m = googleMasterKey(KEY, file, { api });
  const key = newKey();
  const sealed = await m.seal(key, 'agent-1');
  assert.ok(!sealed.includes(key));
  assert.deepEqual(await m.open(sealed, 'agent-1'), key);
  await assert.rejects(m.open(sealed, 'agent-2'), /refused: 400 Decryption failed/);
  assert.equal(seen[0].path, `/v1/${KEY}:encrypt`);
  const { claims } = seen[0];
  assert.deepEqual([claims.iss, claims.sub, claims.aud, claims.exp - claims.iat], ['agents@p-1.iam.gserviceaccount.com', 'agents@p-1.iam.gserviceaccount.com', 'https://cloudkms.googleapis.com/', 3600]);
});

test('its sign-in is used again, and renewed before it runs out', async () => {
  let now = Date.now();
  const m = googleMasterKey(KEY, file, { api, now: () => now });
  seen = [];
  await m.seal(newKey(), 'a');
  now += 30 * 60_000;
  await m.seal(newKey(), 'a');
  assert.equal(new Set(seen.map((s) => s.claims.iat)).size, 1);
  now += 26 * 60_000;
  await m.seal(newKey(), 'a');
  assert.equal(new Set(seen.map((s) => s.claims.iat)).size, 2);
});

test('it tries again when Google is briefly unreachable, but not when it refuses', async () => {
  const m = googleMasterKey(KEY, file, { api, pauseMs: 1 });
  trouble = [503, 'drop', 429];
  assert.ok(await m.seal(newKey(), 'a'));
  trouble = [403];
  await assert.rejects(m.seal(newKey(), 'a'), /refused: 403 Not now/);
  trouble = [503, 503, 503, 503];
  await assert.rejects(m.seal(newKey(), 'a'), /could not be reached: 503/);
  assert.equal(trouble.length, 0);
});

test('a key that was damaged on its way is not accepted', async () => {
  trouble = ['garble'];
  await assert.rejects(googleMasterKey(KEY, file, { api }).seal(newKey(), 'a'), /did not give back/);
});

test('wrong settings are said plainly, without showing the key', () => {
  assert.throws(() => googleMasterKey('master', file), /AGENTS_KMS_KEY must look like/);
  assert.throws(() => googleMasterKey(KEY, join(dir, 'none.json')), /could not be read: ENOENT/);
  writeFileSync(join(dir, 'bad.json'), '{"private_key":"SECRET');
  assert.throws(() => googleMasterKey(KEY, join(dir, 'bad.json')), (e: Error) => /not JSON/.test(e.message) && !e.message.includes('SECRET'));
});
