/**
 * The app-layer stack seam (plan §2/§3, S1).
 *
 * The server imports the published P2P Trust Stack from `server/src/stack/`, not
 * from the vendored `src/`. These tests pin that the re-exports resolve and that
 * CoActOS's `P2PTS/trust-apps/coactos/<org>` layout is computed as intended.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  COACTOS_CONTEXT_ID,
  COACTOS_DB_FILENAME,
  orgKey,
  trustAppDbPath,
  trustAppDir,
  resolveP2ptsHome,
  getVtaPaths,
  VTA_DB_FILENAME,
  VTA_KEYSTORE_FILENAME,
} from '../src/stack/index.js';

test('re-exports the stack platform helpers', () => {
  assert.equal(typeof resolveP2ptsHome(), 'string');
  assert.equal(VTA_DB_FILENAME, 'p2pts-database.db');
  assert.equal(VTA_KEYSTORE_FILENAME, 'p2pts-keystore.db');
  const paths = getVtaPaths('Erika');
  assert.ok(paths.agentDir.includes(`${'vta'}/Erika`), 'agent dir under vta/');
  assert.ok(paths.dbPath.endsWith('p2pts-database.db'));
  assert.ok(paths.keystorePath.endsWith('p2pts-keystore.db'));
});

test('CoActOS trust-app paths follow the P2PTS/trust-apps/coactos/<org> convention', () => {
  assert.equal(COACTOS_CONTEXT_ID, 'coactos');
  assert.equal(COACTOS_DB_FILENAME, 'coactos.db');
  assert.equal(trustAppDir('coactos.example.com', '/tmp/P2PTS'), '/tmp/P2PTS/trust-apps/coactos/coactos.example.com');
  assert.equal(trustAppDbPath('coactos.example.com', '/tmp/P2PTS'), '/tmp/P2PTS/trust-apps/coactos/coactos.example.com/coactos.db');
});

test('org keys are filesystem-safe', () => {
  assert.equal(orgKey('coactos.example.com'), 'coactos.example.com');
  assert.equal(orgKey('Trust Stackers / org'), 'Trust_Stackers___org');
  assert.equal(orgKey('.hidden'), '_hidden');
  assert.equal(orgKey(''), 'default');
});
