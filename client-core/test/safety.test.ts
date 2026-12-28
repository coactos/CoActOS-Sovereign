import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isHateful } from '../src/safety.ts';

const phrase = atob('a2lsbCB5b3Vyc2VsZg==');
const slur = atob('ZmFnZ290');

test('finds words that are only there to hurt, also in disguise', () => {
  for (const t of [phrase, `Just ${phrase.toUpperCase()}!!`, `you ${slur}s`, slur.replace('a', '@').replace('o', '0'), slur.replace('gg', 'gggg'), slur.replace('a', 'á'), `${slur}!`]) assert.ok(isHateful(t), btoa(encodeURI(t)));
});

test('leaves everyday words alone', () => {
  for (const t of ['', 'Spicy soup for 45 people @ 7!', 'Niger and Nigeria', 'The kitchen skills list', 'You killed it yourself, great job', 'Did you hang the picture yourself?', 'A chink in the wall', 'https://example.com/a?b=c$1', 'Привет, как дела?', '你好']) assert.equal(isHateful(t), false, t);
});
