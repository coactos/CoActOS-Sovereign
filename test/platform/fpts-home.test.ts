/**
 * Tests for src/platform/fpts-home.ts — platform-aware FPTS_HOME resolution.
 *
 * Run with:
 *   node --experimental-strip-types --loader ./test-loader.mjs --test test/platform/fpts-home.test.ts
 */

import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  detectPlatform,
  resolveFptsHome,
  getFptsPaths,
  ensureFptsHome,
  getContextPaths,
  ensureContextDir,
  loadFptsConfig,
  saveFptsConfig,
  detectLegacyData,
  type FptsPlatform,
} from '../../src/platform/fpts-home.js';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeTempHome(): { home: string; cleanup: () => void } {
  const home = mkdtempSync(join(tmpdir(), 'fpts-test-home-'));
  return { home, cleanup: () => rmSync(home, { recursive: true, force: true }) };
}

// ---------------------------------------------------------------------------
// detectPlatform
// ---------------------------------------------------------------------------

test('detectPlatform returns a valid platform identifier', () => {
  const platform = detectPlatform();
  const valid: FptsPlatform[] = ['macos', 'linux', 'windows', 'ios', 'android', 'unknown'];
  assert.ok(valid.includes(platform), `Expected valid platform, got "${platform}"`);
});

// ---------------------------------------------------------------------------
// resolveFptsHome
// ---------------------------------------------------------------------------

test('resolveFptsHome respects FPTS_HOME environment variable', () => {
  const original = process.env.FPTS_HOME;
  process.env.FPTS_HOME = '/custom/fpts/path';
  try {
    assert.equal(resolveFptsHome(), '/custom/fpts/path');
  } finally {
    if (original !== undefined) {
      process.env.FPTS_HOME = original;
    } else {
      delete process.env.FPTS_HOME;
    }
  }
});

test('resolveFptsHome returns a non-empty path without env var', () => {
  const original = process.env.FPTS_HOME;
  delete process.env.FPTS_HOME;
  try {
    const home = resolveFptsHome();
    assert.ok(home.length > 0, 'FPTS_HOME should not be empty');
    assert.ok(home.includes('fpts') || home.includes('FPTS'), 'Path should contain fpts/FPTS');
  } finally {
    if (original !== undefined) {
      process.env.FPTS_HOME = original;
    }
  }
});

// ---------------------------------------------------------------------------
// getFptsPaths
// ---------------------------------------------------------------------------

test('getFptsPaths returns correct structure', () => {
  const paths = getFptsPaths('/tmp/test-fpts');
  assert.equal(paths.fptsHome, '/tmp/test-fpts');
  assert.equal(paths.vtaDir, '/tmp/test-fpts/vta');
  assert.equal(paths.vtaKeystorePath, '/tmp/test-fpts/vta/fpts-keystore.db');
  assert.equal(paths.vtaDbPath, '/tmp/test-fpts/vta/fpts-database.db');
  assert.equal(paths.contextsDir, '/tmp/test-fpts/contexts');
  assert.equal(paths.namesDir, '/tmp/test-fpts/names');
  assert.equal(paths.nameCachePath, '/tmp/test-fpts/names/name-cache.db');
  assert.equal(paths.configPath, '/tmp/test-fpts/config.yaml');
});

test('getFptsPaths with no argument uses resolveFptsHome', () => {
  const paths = getFptsPaths();
  assert.ok(paths.fptsHome.length > 0);
  assert.ok(paths.vtaDir.endsWith('vta'));
  assert.ok(paths.contextsDir.endsWith('contexts'));
});

// ---------------------------------------------------------------------------
// ensureFptsHome
// ---------------------------------------------------------------------------

test('ensureFptsHome creates directory structure', () => {
  const { home, cleanup } = makeTempHome();
  try {
    const result = ensureFptsHome(home);
    assert.equal(result, home);
    assert.ok(existsSync(home), 'FPTS_HOME should exist');
    assert.ok(existsSync(join(home, 'vta')), 'vta/ should exist');
    assert.ok(existsSync(join(home, 'contexts')), 'contexts/ should exist');
    assert.ok(existsSync(join(home, 'names')), 'names/ should exist');
  } finally {
    cleanup();
  }
});

test('ensureFptsHome is idempotent', () => {
  const { home, cleanup } = makeTempHome();
  try {
    ensureFptsHome(home);
    // Second call should succeed without error.
    ensureFptsHome(home);
    assert.ok(existsSync(join(home, 'vta')));
  } finally {
    cleanup();
  }
});

// ---------------------------------------------------------------------------
// getContextPaths
// ---------------------------------------------------------------------------

test('getContextPaths returns correct structure', () => {
  const paths = getContextPaths('agent-tui', '/tmp/test-fpts');
  assert.equal(paths.contextDir, '/tmp/test-fpts/contexts/agent-tui');
  assert.equal(paths.keystorePath, '/tmp/test-fpts/contexts/agent-tui/context-keystore.db');
  assert.equal(paths.dbPath, '/tmp/test-fpts/contexts/agent-tui/context-database.db');
});

// ---------------------------------------------------------------------------
// ensureContextDir
// ---------------------------------------------------------------------------

test('ensureContextDir creates context directory', () => {
  const { home, cleanup } = makeTempHome();
  try {
    ensureFptsHome(home);
    const dir = ensureContextDir('test-app', home);
    assert.ok(dir.endsWith(join('contexts', 'test-app')));
    assert.ok(existsSync(dir), 'Context directory should exist');
  } finally {
    cleanup();
  }
});

// ---------------------------------------------------------------------------
// loadFptsConfig / saveFptsConfig
// ---------------------------------------------------------------------------

test('loadFptsConfig returns defaults when config.yaml does not exist', () => {
  const { home, cleanup } = makeTempHome();
  try {
    ensureFptsHome(home);
    const config = loadFptsConfig(home);
    assert.deepEqual(config.bootstrap_urls, []);
    assert.equal(config.default_vta_name, '');
    assert.equal(config.utility_server_url, '');
    assert.equal(config.passphrase_session_timeout_sec, 900);
  } finally {
    cleanup();
  }
});

test('saveFptsConfig and loadFptsConfig round-trip', () => {
  const { home, cleanup } = makeTempHome();
  try {
    ensureFptsHome(home);
    const saved: import('../../src/platform/fpts-home.js').FptsConfig = {
      bootstrap_urls: ['https://boot1.example.com', 'https://boot2.example.com'],
      default_vta_name: 'alice',
      utility_server_url: 'https://utility.example.com',
      passphrase_session_timeout_sec: 600,
    };
    saveFptsConfig(saved, home);
    const loaded = loadFptsConfig(home);
    assert.deepEqual(loaded.bootstrap_urls, saved.bootstrap_urls);
    assert.equal(loaded.default_vta_name, saved.default_vta_name);
    assert.equal(loaded.utility_server_url, saved.utility_server_url);
    assert.equal(loaded.passphrase_session_timeout_sec, saved.passphrase_session_timeout_sec);
  } finally {
    cleanup();
  }
});

// ---------------------------------------------------------------------------
// detectLegacyData
// ---------------------------------------------------------------------------

test('detectLegacyData returns false when no legacy data', () => {
  const { home, cleanup } = makeTempHome();
  try {
    const legacy = detectLegacyData(home, join(home, 'nonexistent'));
    assert.equal(legacy, false);
  } finally {
    cleanup();
  }
});