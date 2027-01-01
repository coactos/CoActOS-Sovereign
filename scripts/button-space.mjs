#!/usr/bin/env node
/**
 * Measures the room around everything that can be tapped, in the app running on an Android test phone
 * (a debug build, unlocked). Run it after changing a page, and before showing the page to anyone.
 *
 *   node scripts/button-space.mjs <adb serial> /personal /settings …
 *
 * Reports neighbours closer than 8 points, and ones that overlap.
 */
import { execFileSync } from 'node:child_process';

const LEAST = 8;
const [serial, ...paths] = process.argv.slice(2);
if (!serial || !paths.length) { console.error('Give the phone’s adb serial and the pages to look at.'); process.exit(2); }
const adb = (...a) => execFileSync(process.env.ADB ?? `${process.env.HOME}/Library/Android/sdk/platform-tools/adb`, ['-s', serial, ...a]).toString();
adb('forward', 'tcp:9334', `localabstract:${adb('shell', 'cat', '/proc/net/unix').match(/webview_devtools_remote_\d+/g).at(-1)}`);
const ws = new WebSocket((await (await fetch('http://127.0.0.1:9334/json')).json()).find((p) => p.type === 'page').webSocketDebuggerUrl);
await new Promise((r) => { ws.onopen = r; });
let n = 0;
const run = (fn, ...args) => new Promise((resolve) => {
  const id = ++n;
  const hear = (m) => { const d = JSON.parse(m.data); if (d.id === id) { ws.removeEventListener('message', hear); resolve(d.result?.result?.value ?? d.result); } };
  ws.addEventListener('message', hear);
  ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression: `(${fn})(...${JSON.stringify(args)})`, awaitPromise: true, returnByValue: true } }));
});

async function look(path, least) {
  history.pushState({}, '', path); dispatchEvent(new PopStateEvent('popstate', { state: {} }));
  // Until what is shown has stopped changing.
  for (let was = '', same = 0, i = 0; i < 24 && same < 4; i++) {
    await new Promise((r) => setTimeout(r, 250));
    const is = document.body.innerText;
    same = is === was ? same + 1 : 0; was = is;
  }
  // Folds open, so that what is in them is measured too.
  for (const f of document.querySelectorAll('[role=button][aria-expanded=false]')) if (f.offsetParent && !/organization/i.test(f.getAttribute('aria-label') ?? '')) f.click();
  await new Promise((r) => setTimeout(r, 700));
  const all = [...document.querySelectorAll('[role=button],[role=radio],[role=checkbox],[role=link],[role=tab],input,textarea')]
    .filter((e) => e.offsetParent && !e.closest('[aria-hidden=true]') && getComputedStyle(e).visibility !== 'hidden')
    .map((e) => ({ e, r: e.getBoundingClientRect(), edged: parseFloat(getComputedStyle(e).borderTopWidth) > 0 || !/rgba\(0, 0, 0, 0\)|transparent/.test(getComputedStyle(e).backgroundColor) || /INPUT|TEXTAREA/.test(e.tagName) }))
    .filter((x) => x.r.width > 0 && x.r.height > 0 && x.edged); // without an edge, nothing looks cramped
  const name = (e) => (e.getAttribute('aria-label') || e.innerText || e.placeholder || e.tagName).trim().replace(/\s+/g, ' ').slice(0, 40);
  // Rows of one list meet on purpose: as wide as each other, one right under the other, with square corners.
  const list = (a, b) => [a, b].every((x) => parseFloat(getComputedStyle(x.e).borderTopLeftRadius) === 0) && Math.abs(a.r.left - b.r.left) < 1 && Math.abs(a.r.width - b.r.width) < 1;
  const found = [];
  all.forEach((a, i) => all.slice(i + 1).forEach((b) => {
    if (a.e.contains(b.e) || b.e.contains(a.e) || list(a, b)) return;
    const x = Math.max(a.r.left, b.r.left) - Math.min(a.r.right, b.r.right), y = Math.max(a.r.top, b.r.top) - Math.min(a.r.bottom, b.r.bottom);
    if (Math.max(x, y) < least - 0.5) found.push(`${Math.round(Math.max(x, y))} points: “${name(a.e)}” and “${name(b.e)}”`);
  }));
  return { at: decodeURIComponent(location.pathname), tappable: all.length, found };
}
let bad = 0;
for (const p of paths) {
  const r = await run(look, p, LEAST);
  if (!r.found) { console.log(`? ${p} could not be measured`); bad++; continue; }
  console.log(`${r.found.length ? '✖' : '✔'} ${r.at} (${r.tappable})`);
  for (const f of r.found) console.log(`    ${f}`);
  bad += r.found.length;
}
ws.close();
process.exitCode = bad ? 1 : 0;
