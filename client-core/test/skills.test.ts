/** Sending a person's skills to each organization they joined. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { InstanceClient, SkillSync, skillKey, type SharedSkill, type SkillSnapshot } from '../src/index.ts';

const A = 'https://a.example.com';
const B = 'https://b.example.com';
const welding: SharedSkill = { uuid: 'w', name: 'Welding', description: '', category: '', mastery: 'mid' };
const accounts: SharedSkill = { uuid: 'a', name: 'Accounts', description: '', category: '', mastery: 'expert' };

/** A phone with skills, some hidden, talking to instances through real requests. */
function phone(respond: (url: string, body: SkillSnapshot) => Promise<Response> | Response) {
  const p = {
    revision: 1,
    skills: [accounts, welding] as SharedSkill[],
    hidden: new Map<string, string[]>(),
    requests: [] as Array<{ org: string; body: string }>,
    recorded: new Map<string, { revision?: number; error?: string }>(),
    readFails: false,
    sync: null as unknown as SkillSync,
  };
  const fetchImpl = (async (url: string, init: RequestInit) => {
    p.requests.push({ org: new URL(url).origin, body: String(init.body) });
    return respond(url, JSON.parse(String(init.body)));
  }) as unknown as typeof fetch;
  p.sync = new SkillSync({
    timeoutMs: 40,
    snapshot: async (org) => {
      if (p.readFails) throw new Error('database is locked');
      // The extra field stands in for anything local that must not travel.
      return { revision: p.revision, skills: p.skills.filter((s) => !p.hidden.get(org)?.includes(s.uuid)).map((s) => ({ ...s, hiddenFrom: ['elsewhere'] })) };
    },
    send: (org, snapshot) => new InstanceClient(org, fetchImpl).setMySkills('token', snapshot),
    record: async (org, outcome) => { p.recorded.set(org, outcome); },
  });
  return p;
}
const ok = (body: SkillSnapshot) => Response.json({ applied: true, revision: body.revision });

test('a hidden skill is not in the request to that organization, nor is any sign of it', async () => {
  const p = phone((_u, b) => ok(b));
  p.hidden.set(A, ['w']);
  assert.deepEqual([...await p.sync.sync([A, B])], [[A, 'synced'], [B, 'synced']]);
  const to = (org: string) => p.requests.find((r) => r.org === org)!.body;
  assert.doesNotMatch(to(A), /weld|"w"|hidden/i);
  assert.deepEqual(JSON.parse(to(A)), { revision: 1, skills: [accounts] });
  assert.deepEqual(JSON.parse(to(B)).skills, [accounts, welding]);
});

test('an organization that fails or never answers holds up no other, stays pending, and gets it later', async () => {
  let down = true;
  const p = phone((url, b) => {
    if (down && url.startsWith(A)) return new Promise<Response>(() => {});
    if (down && url.includes('//c.')) return Response.json({ error: 'Down for repairs' }, { status: 503 });
    return ok(b);
  });
  const C = 'https://c.example.com';
  assert.deepEqual([...await p.sync.sync([A, B, C])], [[A, 'pending'], [B, 'synced'], [C, 'pending']]);
  assert.match(p.recorded.get(A)!.error!, /did not answer/);
  assert.equal(p.recorded.get(C)!.error, 'Down for repairs');
  assert.deepEqual(p.recorded.get(B), { revision: 1 });
  down = false;
  assert.deepEqual([...await p.sync.sync([A, C])], [[A, 'synced'], [C, 'synced']]);
});

test('when the skills cannot be read, nothing is sent', async () => {
  const p = phone((_u, b) => ok(b));
  p.readFails = true;
  assert.equal((await p.sync.sync([A])).get(A), 'pending');
  assert.match(p.recorded.get(A)!.error!, /locked/);
  p.readFails = false;
  p.skills = undefined as never;
  assert.equal((await p.sync.sync([A])).get(A), 'pending');
  assert.equal(p.requests.length, 0);
});

test('someone who never recorded a skill sends nothing; someone who removed them all sends an empty set', async () => {
  const p = phone((_u, b) => ok(b));
  p.skills = [];
  p.revision = 0;
  assert.equal((await p.sync.sync([A])).get(A), 'nothing');
  assert.equal(p.requests.length, 0);
  p.revision = 5;
  assert.equal((await p.sync.sync([A])).get(A), 'synced');
  assert.deepEqual(JSON.parse(p.requests[0].body), { revision: 5, skills: [] });
});

test('a change made while a send is under way goes out right after it, in order', async () => {
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  const p = phone(async (_u, b) => { if (b.revision === 1) await gate; return ok(b); });
  const first = p.sync.sync([A]);
  await new Promise((r) => setTimeout(r, 5));
  p.revision = 2;
  p.hidden.set(A, ['w']);
  const later = [p.sync.sync([A]), p.sync.sync([A])];
  release();
  await Promise.all([first, ...later]);
  assert.deepEqual(p.requests.map((r) => JSON.parse(r.body).revision), [1, 2]);
  assert.deepEqual(p.recorded.get(A), { revision: 2 });
});

test('an organization that holds a newer copy is left as it is', async () => {
  const p = phone(() => Response.json({ applied: false, revision: 9 }));
  assert.equal((await p.sync.sync([A])).get(A), 'pending');
  assert.match(p.recorded.get(A)!.error!, /newer copy/);
});

test('names that differ in case or spacing are one skill', () => {
  assert.equal(skillKey('  Public   Speaking '), skillKey('public speaking'));
});
