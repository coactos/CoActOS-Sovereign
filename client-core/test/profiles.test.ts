/** The one profile each organization gets: which one, exactly what is sent, and when a send counts. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { InstanceClient, ProfileSync, profileFor, sharedProfile, type DeviceProfile, type DeviceProfileDetail } from '../src/index.ts';

const A = 'https://a.example.com';
const B = 'https://b.example.com';
const prof = (uuid: string, isDefault = false): DeviceProfile => ({ uuid, label: `${uuid} label`, purpose: null, isDefault });
const detail = (claimKey: string, disclosure: string, claimValue: string | null = `${claimKey} value`): DeviceProfileDetail => ({ claimKey, claimValue, disclosure });

test('the chosen profile, else the one default, else none', () => {
  const list = [prof('work', true), prof('home')];
  assert.deepEqual([profileFor(list, 'home')?.profile.uuid, profileFor(list, 'home')?.chosen], ['home', true]);
  assert.deepEqual([profileFor(list, null)?.profile.uuid, profileFor(list, null)?.chosen], ['work', false]);
  assert.equal(profileFor(list, 'deleted')?.profile.uuid, 'work');
  assert.equal(profileFor([prof('work'), prof('home')], null), null);
  assert.equal(profileFor([prof('work', true), prof('home', true)], null), null, 'two defaults are not a clear one');
  assert.equal(profileFor([], null), null);
});

test('only details marked to share are included', () => {
  const s = sharedProfile(prof('work'), [detail('role', 'always'), detail('phone', 'discretionary'), detail('salary', 'never'), detail('age', 'zkp_only'), detail('empty', 'always', null)]);
  assert.deepEqual(s, { uuid: 'work', label: 'work label', purpose: '', details: [{ key: 'role', value: 'role value' }] });
});

function phone(there: { profile: unknown; earlier: Array<{ uuid: string }> }, put: (body: Record<string, any>) => Promise<Response> | Response) {
  const p = { requests: [] as Array<{ org: string; method: string; body: string }>, recorded: new Map<string, { revision?: number; error?: string }>(), readFails: false, none: false, sync: null as unknown as ProfileSync };
  const fetchImpl = (async (url: string, init: RequestInit) => {
    p.requests.push({ org: new URL(url).origin, method: init.method!, body: String(init.body ?? '') });
    return init.method === 'GET' ? Response.json(there) : put(JSON.parse(String(init.body)));
  }) as unknown as typeof fetch;
  p.sync = new ProfileSync({
    timeoutMs: 40,
    snapshot: async () => {
      if (p.readFails) throw new Error('database is locked');
      if (p.none) return null;
      return { revision: 7, profile: { ...sharedProfile(prof('work'), [detail('role', 'always')]), secret: 'local only' } as never, onDevice: ['work', 'home', 'dating'] };
    },
    current: (org) => new InstanceClient(org, fetchImpl).myProfile('token'),
    send: (org, body) => new InstanceClient(org, fetchImpl).setMyProfile('token', body),
    record: async (org, outcome) => { p.recorded.set(org, outcome); },
  });
  return p;
}
const puts = (p: ReturnType<typeof phone>) => p.requests.filter((r) => r.method === 'PUT').map((r) => JSON.parse(r.body));

test('a send holds the one profile, and names only copies that organization already has', async () => {
  const p = phone({ profile: { uuid: 'home' }, earlier: [{ uuid: 'work' }, { uuid: 'lost' }] }, (b) => Response.json({ applied: true, revision: b.revision }));
  assert.deepEqual([...await p.sync.sync([A])], [[A, 'synced']]);
  assert.deepEqual(puts(p), [{ revision: 7, profile: { uuid: 'work', label: 'work label', purpose: '', details: [{ key: 'role', value: 'role value' }] }, held: ['work', 'home'] }]);
  assert.doesNotMatch(p.requests.map((r) => r.body).join(), /dating|secret|lost/);
  assert.deepEqual(p.recorded.get(A), { revision: 7 });
});

test('a failed read, no clear profile, a refusal or silence never counts as sent', async () => {
  const none = { profile: null, earlier: [] };
  const p = phone(none, () => Response.json({ applied: true, revision: 7 }));
  p.readFails = true;
  assert.deepEqual([...await p.sync.sync([A])], [[A, 'pending']]);
  p.readFails = false; p.none = true;
  assert.deepEqual([...await p.sync.sync([A])], [[A, 'nothing']]);
  assert.equal(p.requests.length, 0, 'nothing went out');

  const newer = phone(none, () => Response.json({ applied: false, revision: 9 }));
  await newer.sync.sync([A]);
  assert.match(newer.recorded.get(A)!.error!, /newer copy/);

  const down = phone(none, () => new Promise<Response>(() => {}));
  assert.deepEqual([...await down.sync.sync([A, B])], [[A, 'pending'], [B, 'pending']]);
  assert.match(down.recorded.get(B)!.error!, /did not answer/);
});
