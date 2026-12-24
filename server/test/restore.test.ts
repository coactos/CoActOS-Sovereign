/** A lost phone: the words and one organization's address bring back the identity, sign-in without an invitation, and the chat history. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { InstanceClient, memoryChatStore } from '@coactos/client-core';
import { candidateSigningKeys, decodeRotationLogEntry } from '@coactos/vta-core';
import { deviceWithVta, simulatedDevice } from '../scripts/device-sim.ts';
import { startInstance, type RunningInstance } from './helpers.ts';

let acme: RunningInstance;
let beta: RunningInstance;
type Dev = Awaited<ReturnType<typeof deviceWithVta>>;
let ada: Dev;
let pat: Dev;
const at = (i: RunningInstance) => new InstanceClient(i.url);

before(async () => {
  [acme, beta] = await Promise.all([startInstance('acme.example.com'), startInstance('beta.example.com')]);
  [ada, pat] = await Promise.all([deviceWithVta('Ada'), deviceWithVta('Pat')]);
  for (const i of [acme, beta]) {
    await ada.client.useLink(await i.setupLink('Org'), 'Ada');
    const { joinUrl } = await at(i).createInvite(await ada.client.accessToken(i.url), { maxUses: 2 });
    await pat.client.useLink(joinUrl, 'Pat');
  }
});
after(async () => { await Promise.all([acme.close(), beta.close()]); });

/** What the restore screen does with the words. */
async function restored(from: RunningInstance) {
  const [key] = await candidateSigningKeys(pat.mnemonic, 1);
  const { did } = await at(from).lookupByKey(Buffer.from(key).toString('base64'));
  const { rotationLog } = await at(from).didLog(did);
  const next = await simulatedDevice();
  await next.vta.restoreFromSeedPhrase(pat.mnemonic, did, rotationLog.map((e) => decodeRotationLogEntry(new Uint8Array(Buffer.from(e, 'base64')))), 'Pat');
  return next;
}

test('found at one organization, the identity signs in at that one and at the others', async () => {
  const next = await restored(acme);
  for (const i of [acme, beta]) {
    const me = await at(i).me(await next.client.accessToken(i.url));
    assert.deepEqual([me.did, me.displayName], [pat.did, 'Pat']);
  }
  const stranger = await deviceWithVta('Stranger');
  const [key] = await candidateSigningKeys(stranger.mnemonic, 1);
  await assert.rejects(at(acme).lookupByKey(Buffer.from(key).toString('base64')), (e: { status?: number }) => e.status === 404);
});

test('old messages can be read again, new ones sent, and the other side reads those', async () => {
  const a = await ada.client.chatEngine(acme.url, memoryChatStore());
  const p = await pat.client.chatEngine(acme.url, memoryChatStore());
  const conv = await at(acme).startConversation(await ada.client.accessToken(acme.url), { kind: 'direct', did: pat.did });
  await a.send(conv.id, { t: 'text', body: 'From Ada, before' });
  await p.send(conv.id, { t: 'text', body: 'From Pat, before' });

  const next = await restored(acme);
  const n = await next.client.chatEngine(acme.url, memoryChatStore());
  const texts = async (e: typeof n) => (await e.messages(conv.id)).map((m) => (m.content as { body?: string } | null)?.body ?? m.error);
  assert.deepEqual(await texts(n), ['From Ada, before', 'From Pat, before']);
  await n.send(conv.id, { t: 'text', body: 'From the new phone' });
  await a.send(conv.id, { t: 'text', body: 'Welcome back' });
  const all = ['From Ada, before', 'From Pat, before', 'From the new phone', 'Welcome back'];
  for (const e of [a, n, p]) assert.deepEqual(await texts(e), all, 'the old phone, if it still exists, reads along');
});
