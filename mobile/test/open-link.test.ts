/** coactos:// links opened from outside the app: which ones lead somewhere, and when one is not shown again. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { linkDestination, linkUsed, onLinkOpened, type LinkPort } from '../src/open-link.js';

const link = (kind: string, token = 'abc') => `coactos://${kind}?instance=${encodeURIComponent('https://demo.example.com')}&token=${token}`;
const page = (l: string) => `/add?link=${encodeURIComponent(l)}`;

test('links to join, apply or set up lead to the page that asks first; nothing else does', () => {
  for (const kind of ['join', 'apply', 'setup']) assert.equal(linkDestination(link(kind)), page(link(kind)));
  // A page on the web must not start signing in a computer. That code is scanned.
  for (const other of [link('link'), link('connect'), link('agent'), link('nonsense'), 'coactos://join', 'https://demo.example.com/join', 'coactos://join?instance=javascript:1&token=a', '', undefined]) assert.equal(linkDestination(other), null, String(other));
});

const phone = (launch?: string) => {
  let opened: (e: { url?: string }) => void = () => {};
  const port: LinkPort = { getLaunchUrl: async () => (launch ? { url: launch } : undefined), addListener: async (_e, cb) => { opened = cb; } };
  return { port, open: (url: string) => opened({ url }) };
};
const store = () => { const m = new Map<string, string>(); return { m, getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); } }; };
const settled = () => new Promise((r) => setTimeout(r, 5));

test('a link that starts the app is shown until it was used, and then not when the phone brings it again', async () => {
  const kept = store();
  const start = async (launch?: string) => { const pages: string[] = []; onLinkOpened((p) => { pages.push(p); }, phone(launch).port, kept); await settled(); return pages; };
  assert.deepEqual(await start(), []);
  assert.deepEqual(await start(link('join')), [page(link('join'))]);
  assert.deepEqual(await start(link('join')), [page(link('join'))], 'pressed again after going back');
  linkUsed(link('join'), kept);
  assert.deepEqual(await start(link('join')), []);
  assert.deepEqual(await start(link('join', 'new')), [page(link('join', 'new'))]);
  assert.ok(![...kept.m.values()].some((v) => v.includes('abc')), 'the link itself is not kept');
});

test('a link opened while the app is running is shown each time, and not twice when iOS says it both ways', async () => {
  const pages: string[] = [];
  const p = phone(link('join'));
  onLinkOpened((x) => { pages.push(x); }, p.port, store());
  p.open(link('join'));
  await settled();
  assert.equal(pages.length, 1);
  p.open(link('join'));
  assert.equal(pages.length, 2);
});
