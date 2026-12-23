/** The person's own skills: kept here, hidden per organization, and tracked until each organization has them. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SqliteDataSource } from '@p2p-trust-stack/core/db/sqlite-data-source.js';
import { AppStore, type SkillOffer } from '../src/index.ts';

const open = () => AppStore.open(new SqliteDataSource(':memory:'));
const ACME = 'https://acme.example.com';
const BETA = 'https://beta.example.com';
const names = async (s: AppStore, org: string) => (await s.skillSnapshot(org)).skills.map((x) => x.name);

test('skills are added, changed and removed; names are unique ignoring case and spacing', async () => {
  const s = await open();
  assert.deepEqual(await s.skillSnapshot(ACME), { revision: 0, skills: [] });
  const a = await s.createSkill({ name: ' Facilitation ', category: 'governance', mastery: 'mid' });
  assert.deepEqual([a.name, a.description, a.category, a.mastery, a.hiddenFrom], ['Facilitation', '', 'governance', 'mid', []]);
  await assert.rejects(s.createSkill({ name: 'FACILITATION', mastery: 'expert' }), /already have a skill called “Facilitation”/);
  const b = await s.createSkill({ name: 'Public  speaking', mastery: 'learning' });
  await assert.rejects(s.updateSkill(b.uuid, { name: 'facilitation' }), /already have/);
  await assert.rejects(s.createSkill({ name: 'x', mastery: 'guru' as never }), /level/);
  await assert.rejects(s.createSkill({ name: '  ', mastery: 'mid' }), /name/);

  const up = await s.updateSkill(a.uuid, { name: 'facilitation', mastery: 'expert' });
  assert.deepEqual([up.uuid, up.name, up.category, up.mastery], [a.uuid, 'facilitation', 'governance', 'expert']);
  await s.removeSkill(b.uuid);
  assert.deepEqual((await s.listSkills()).map((x) => x.name), ['facilitation']);
});

test('every organization sees every skill, except the ones hidden from it', async () => {
  const s = await open();
  const a = await s.createSkill({ name: 'Welding', mastery: 'mid' });
  await s.createSkill({ name: 'Accounts', mastery: 'expert' });
  assert.deepEqual([await names(s, ACME), await names(s, BETA)], [['Accounts', 'Welding'], ['Accounts', 'Welding']]);

  await s.setSkillHidden(a.uuid, ACME, true);
  await s.setSkillHidden(a.uuid, ACME, true);
  assert.deepEqual([await names(s, ACME), await names(s, BETA)], [['Accounts'], ['Accounts', 'Welding']]);
  assert.deepEqual((await s.listSkills()).map((x) => x.hiddenFrom), [[], [ACME]]);
  // Another spelling of the same address is the same organization.
  assert.deepEqual(await names(s, 'https://ACME.example.com/'), ['Accounts']);
  assert.ok(!JSON.stringify(await s.skillSnapshot(ACME)).includes(a.uuid), 'and nothing says a skill was held back');

  await s.setSkillHidden(a.uuid, `${ACME}/`, false);
  assert.deepEqual(await names(s, ACME), ['Accounts', 'Welding']);
});

test('every change makes organizations due again; only an accepted send clears that', async () => {
  const s = await open();
  const revs: number[] = [];
  const rev = async () => { const r = (await s.skillSyncState()).revision; revs.push(r); return r; };
  await rev();
  const a = await s.createSkill({ name: 'Welding', mastery: 'mid' }); await rev();
  await s.updateSkill(a.uuid, { mastery: 'expert' }); await rev();
  await s.setSkillHidden(a.uuid, ACME, true); await rev();
  const r = await rev();
  assert.deepEqual(revs.slice(0, 4), [...new Set(revs)].sort((x, y) => x - y), 'always grows, even within a millisecond');

  await s.recordSkillSync(ACME, { revision: r });
  await s.recordSkillSync(BETA, { error: 'offline' });
  let st = Object.fromEntries((await s.skillSyncState()).orgs.map((o) => [o.org, o]));
  assert.deepEqual([st[ACME].revision, st[ACME].error, st[BETA].revision, st[BETA].syncedAt, st[BETA].error], [r, null, 0, null, 'offline']);
  // A failure keeps what was accepted before, and a late older answer does not take it back.
  await s.recordSkillSync(ACME, { error: 'offline' });
  await s.recordSkillSync(ACME, { revision: r - 1 });
  st = Object.fromEntries((await s.skillSyncState()).orgs.map((o) => [o.org, o]));
  assert.equal(st[ACME].revision, r);
  await s.removeSkill(a.uuid);
  assert.ok((await rev()) > r);
});

test('levels on record in organizations are offered once; the highest counts and the person decides', async () => {
  const s = await open();
  await s.createSkill({ name: 'Baking', mastery: 'beginner' });
  await s.createSkill({ name: 'Accounts', mastery: 'expert' });
  const offers: SkillOffer[] = [
    { org: ACME, name: 'baking', mastery: 'expert' }, { org: ACME, name: 'Baking', mastery: 'mid' },
    { org: ACME, name: 'Accounts', mastery: 'mid' }, // lower than the person's own: nothing to ask
    { org: ACME, name: 'Welding', category: 'craft', mastery: 'mid' }, { org: BETA, name: 'WELDING', mastery: 'learning' },
    { org: BETA, name: 'Juggling', mastery: 'mid' },
  ];
  const asked = await s.suggestSkills(offers);
  assert.deepEqual(asked.map((x) => [x.key, x.mastery, x.levels, x.current]), [
    ['baking', 'expert', ['mid', 'expert'], 'beginner'], ['juggling', 'mid', ['mid'], null], ['welding', 'mid', ['learning', 'mid'], null],
  ]);
  assert.deepEqual(await s.decideSkillOffers(offers, ['baking', 'welding']), { added: 1, raised: 1 });
  assert.deepEqual((await s.listSkills()).map((x) => [x.name, x.mastery, x.category]), [['Accounts', 'expert', ''], ['Baking', 'expert', ''], ['Welding', 'mid', 'craft']]);
  assert.deepEqual(await s.suggestSkills(offers), [], 'Juggling was declined, so it is not asked again');
  assert.equal((await s.suggestSkills([{ org: ACME, name: 'Juggling', mastery: 'mid' }])).length, 1, 'another organization’s record is a new question');
});

test('declining everything changes no skill and sends nothing', async () => {
  const s = await open();
  await s.decideSkillOffers([{ org: ACME, name: 'Baking', mastery: 'mid' }], []);
  assert.deepEqual([(await s.listSkills()).length, (await s.skillSyncState()).revision], [0, 0]);
});

test('several organizations can be served at once, while something changes', async () => {
  const s = await open();
  await s.createSkill({ name: 'Welding', mastery: 'mid' });
  const out = await Promise.all([
    s.skillSnapshot(ACME), s.skillSnapshot(BETA), s.createSkill({ name: 'Baking', mastery: 'mid' }), s.recordSkillSync(ACME, { revision: 1 }), s.skillSnapshot(ACME), s.listSkills(),
  ]);
  assert.equal(out[0].skills.length >= 1 && out[1].skills.length >= 1, true);
  assert.deepEqual(await names(s, ACME), ['Baking', 'Welding']);
});
