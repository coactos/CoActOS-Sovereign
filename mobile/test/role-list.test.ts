import { test } from 'node:test';
import assert from 'node:assert/strict';
import { circleLabel, circleNoun, groupRoles } from '../src/role-list.js';

const kitchen = { id: 'k', name: 'Kitchen', kind: 'team' as const, parentId: null };
const pastry = { id: 'p', name: 'Pastry', kind: 'project' as const, parentId: 'k' };
const other = { id: 'k2', name: 'Kitchen', kind: 'project' as const, parentId: null };

test('a top-level circle is a Space; inside one it is a team or project', () => {
  assert.deepEqual([kitchen, other, pastry, { ...pastry, kind: 'team' as const }].map(circleNoun), ['Space', 'Space', 'project', 'team']);
  assert.equal(circleLabel(kitchen, [kitchen]), 'Kitchen · Space');
  assert.equal(circleLabel(pastry, [kitchen, pastry]), 'Pastry · project in Kitchen');
  assert.equal(circleLabel(pastry, [pastry]), 'Pastry · project', 'a Space the person cannot see is not named');
});

test('roles are listed under where they belong, and Spaces with the same name stay apart', () => {
  const role = (name: string, circleId: string | null, circleName: string | null) => ({ name, circleId, circleName });
  const groups = groupRoles([
    role('Icing', 'p', 'Pastry'), role('Cook', 'k', 'Kitchen'), role('Porter', 'k', 'Kitchen'), role('Chef', 'k2', 'Kitchen'),
    role('Old', 'gone', 'Archived team'), role('Treasurer', null, null),
  ], [kitchen, pastry, other]);
  assert.deepEqual(groups.map((g) => [g.id, g.label, g.roles.map((r) => r.name)]), [
    [null, 'Organization-wide', ['Treasurer']],
    ['gone', 'Archived team', ['Old']],
    ['k', 'Kitchen · Space', ['Cook', 'Porter']],
    ['k2', 'Kitchen · Space', ['Chef']],
    ['p', 'Pastry · project in Kitchen', ['Icing']],
  ]);
  assert.deepEqual(groupRoles([], []), []);
});
