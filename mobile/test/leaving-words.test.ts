import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isFormer, whatEnds } from '../src/leaving-words.js';

const none = { did: 'd', displayName: 'Grace', endsAgents: [], orphansAgents: [], closes: [], closesHidden: 0, roles: 0, renewals: 0, kept: 0 };

test('says only what ends', () => {
  assert.deepEqual(whatEnds(none, 'Acme', false), [
    'Grace can no longer open Acme. Their membership, groups and chats there end.', 'What they did stays on record under their name.']);
  const all = whatEnds({ ...none, endsAgents: ['Scribe'], orphansAgents: ['Gina', 'Max'], closes: ['Diary'], roles: 1, renewals: 2, kept: 1 }, 'Acme', true);
  assert.deepEqual(all, [
    'You can no longer open Acme. Your membership, groups and chats there end.',
    '1 role becomes open again.',
    'Scribe, your own AI agent, leaves too.',
    'Gina and Max pause until someone else answers for them.',
    'Diary is archived, because nobody else is in it.',
    '2 repeating fees stop renewing.',
    'What you did stays on record under your name.',
    '1 document of your own is still kept there. Copy what you need first.']);
});

test('a group the viewer may not see is counted, not named', () => {
  assert.ok(whatEnds({ ...none, closes: ['Diary'], closesHidden: 1 }, 'Acme', false).includes('2 groups are archived, because nobody else is in them.'));
});

test('knows the answer of an organization one is no longer in', () => {
  assert.equal(isFormer('You are no longer a member of this organization.'), true);
  assert.equal(isFormer('Not signed in.'), false);
});
