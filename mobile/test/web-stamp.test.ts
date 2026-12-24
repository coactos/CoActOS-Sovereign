/** The app must never ship screens from other code than its agent: a sync notices that they are old. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SHELL = path.join(REPO, 'device-shell');

test('screens exported before a change count as old, and so do ones without a stamp', async () => {
  const { isCurrent, sourceHash, writeStamp } = await import(path.join(SHELL, 'scripts', 'web-stamp.mjs')) as {
    isCurrent(repo: string, www: string): boolean; sourceHash(repo: string): string; writeStamp(repo: string, www: string, sources: string): void;
  };
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'web-stamp-'));
  const put = (f: string, text: string) => { fs.mkdirSync(path.dirname(path.join(repo, f)), { recursive: true }); fs.writeFileSync(path.join(repo, f), text); };
  try {
    put('mobile/src/app/shell.tsx', 'one');
    put('client-core/src/index.ts', 'a');
    put('www/index.html', '');
    const www = path.join(repo, 'www');
    assert.equal(isCurrent(repo, www), false);
    writeStamp(repo, www, sourceHash(repo));
    assert.equal(isCurrent(repo, www), true);
    for (const f of ['mobile/src/app/shell.tsx', 'client-core/src/index.ts', 'vta-core/src/new.ts']) {
      put(f, 'changed');
      assert.equal(isCurrent(repo, www), false, f);
      writeStamp(repo, www, sourceHash(repo));
    }
  } finally { fs.rmSync(repo, { recursive: true, force: true }); }
});

test('both ways of preparing the phone apps export the screens first, and creating an identity says so', () => {
  const { scripts } = JSON.parse(fs.readFileSync(path.join(SHELL, 'package.json'), 'utf8')) as { scripts: Record<string, string> };
  for (const s of ['sync', 'ios:sync']) assert.match(scripts[s], /^node scripts\/build-web\.mjs --if-changed && /, s);
  const shell = fs.readFileSync(path.join(REPO, 'mobile/src/app/shell.tsx'), 'utf8');
  assert.match(shell.slice(shell.indexOf('const create = async'), shell.indexOf('const openWith')), /createIdentity\(/);
  assert.match(fs.readFileSync(path.join(REPO, 'mobile/src/agent.ts'), 'utf8'), /create: true/);
});
