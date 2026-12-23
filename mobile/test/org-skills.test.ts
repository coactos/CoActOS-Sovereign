import { test } from 'node:test';
import assert from 'node:assert/strict';
import { skillsInOrg } from '../src/org-skills.js';

const ORG = 'https://acme.example';
const skill = (uuid: string, hiddenFrom: string[] = []) => ({
  uuid, name: uuid, description: '', category: '', mastery: 'mid' as const, createdAt: 0, updatedAt: 0, hiddenFrom,
});
const { hiddenFrom: _h, createdAt: _c, updatedAt: _u, ...baking } = skill('baking');
const server = { revision: 3, syncedAt: '2026-01-01T00:00:00Z', skills: [baking], earlier: [] };

test('shows what the organization has, and what is hidden from it alone', () => {
  const v = skillsInOrg(server, ORG, {
    skills: [skill('baking', ['https://beta.example']), skill('juggling', [`${ORG}/`])],
    sync: { revision: 3, orgs: [{ org: ORG, revision: 3, syncedAt: 1, error: null }] },
  });
  assert.deepEqual(v.shown.map((s) => s.uuid), ['baking']);
  assert.deepEqual(v.hidden?.map((s) => s.uuid), ['juggling']);
  assert.equal(v.pending, false);
});

test('says when a change has not arrived yet, and why', () => {
  const v = skillsInOrg(server, ORG, { skills: [], sync: { revision: 4, orgs: [{ org: ORG, revision: 3, syncedAt: 1, error: 'offline' }] } });
  assert.deepEqual([v.pending, v.error], [true, 'offline']);
});

test('a linked browser does not claim to know what is hidden', () => {
  assert.equal(skillsInOrg(server, ORG, null).hidden, null);
});
