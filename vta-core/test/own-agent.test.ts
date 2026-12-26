/** AI agents whose keys come from the person's own. A change in how they are made would lose every such agent, so it is pinned. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { agentSeed } from '../src/index.ts';

const root = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
const LABEL = '00112233445566778899aabbccddeeff';

test('an agent’s seed is HKDF-SHA256 of the person’s seed and the label', () => {
  const prk = createHmac('sha256', 'coactos/own-agent/v1').update(root).digest();
  const expected = createHmac('sha256', prk).update(Buffer.concat([Buffer.from(LABEL), Buffer.from([1])])).digest();
  assert.deepEqual(Buffer.from(agentSeed(root, LABEL)), expected);
});

test('another label or another person gives another agent', () => {
  const hex = (r: Uint8Array, l: string) => Buffer.from(agentSeed(r, l)).toString('hex');
  assert.equal(new Set([hex(root, LABEL), hex(root, `${LABEL}0`), hex(root.map((x) => x ^ 1), LABEL), Buffer.from(root).toString('hex')]).size, 4);
});

test('a label the server made up is refused when it is not one', () => {
  for (const bad of ['', 'short', 'x'.repeat(65), 'has spaces in it, so no']) assert.throws(() => agentSeed(root, bad), /label/);
  assert.throws(() => agentSeed(root.slice(1), LABEL), /32 bytes/);
});
