#!/usr/bin/env node
/**
 * Apps and servers are updated at different times, so each has to work with the release before it.
 *
 *   node scripts/mixed-versions.mjs app      this app with the released server
 *   node scripts/mixed-versions.mjs server   this server with the released app
 *
 * Runs the released server tests, which drive a whole app against a whole server, with one of the two
 * taken from this checkout. A second argument names another release (default: the newest tag that is not
 * this very commit), and more arguments name test files.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const NEW = join(dirname(fileURLToPath(import.meta.url)), '..');
const [side, given, ...only] = process.argv.slice(2);
if (side !== 'app' && side !== 'server') { console.error('Say which one is new: app or server.'); process.exit(2); }
const git = (...a) => execFileSync('git', a, { cwd: NEW, encoding: 'utf8' }).trim();
const here = git('tag', '--points-at', 'HEAD').split('\n');
const tag = given || git('tag', '--list', 'v*', '--sort=-v:refname').split('\n').find((t) => !here.includes(t));

/** What is meant to be different since that release: test files, or names of tests. Say why. */
const SKIP = {
  // Phones get their notifications through the sending service since 1.0.11, with a handle in place of the phone's address.
  'v1.0.10': { files: ['push.test.ts'], tests: ['gets a content-free push', 'gets a push for the next message', 'push only to devices that are not connected'] },
  // That test took the server's version from the app. Fixed in 1.0.17; with one version on both sides it still runs.
  'v1.0.16': { files: [], tests: ['an admin turns nightly updates off'] },
  // Its only test also checks that members cannot add links. Since 1.0.24 they can, unless a Space's rules say otherwise.
  'v1.0.23': { files: ['space-content.test.ts'], tests: [] },
};

const skip = { files: [], tests: [], ...SKIP[tag] };

const OLD = realpathSync(mkdtempSync(join(tmpdir(), 'coactos-mixed-')));
process.on('exit', () => rmSync(OLD, { recursive: true, force: true }));
execFileSync('sh', ['-c', 'git archive "$1" | tar -x -C "$2"', 'sh', tag, OLD], { cwd: NEW });
// The same outside packages, and that release's own.
mkdirSync(join(OLD, 'node_modules/@coactos'), { recursive: true });
for (const n of readdirSync(join(NEW, 'node_modules'))) if (n !== '@coactos') symlinkSync(join(NEW, 'node_modules', n), join(OLD, 'node_modules', n));
for (const n of ['app-core', 'vta-core', 'client-core']) symlinkSync(join(OLD, n), join(OLD, 'node_modules/@coactos', n));

const tests = (only.length ? only : readdirSync(join(OLD, 'server/test')).filter((f) => f.endsWith('.test.ts') && !skip.files.includes(f))).map((f) => `test/${f}`);
console.log(`${side === 'app' ? `this app, server ${tag}` : `this server, app ${tag}`}: ${tests.length} files`);
const r = spawnSync(process.execPath, ['--no-warnings', '--loader', join(NEW, 'scripts/mixed-loader.mjs'), '--test', '--test-timeout=100000', ...skip.tests.map((t) => `--test-skip-pattern=${t}`), ...tests], {
  cwd: join(OLD, 'server'), stdio: 'inherit', env: { ...process.env, MIXED_OLD: OLD, MIXED_NEW: realpathSync(NEW), MIXED_SIDE: side },
});
process.exitCode = r.status ?? 1;
