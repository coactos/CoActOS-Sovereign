// Verifies the published P2P Trust Stack packages are importable in this repo.
// Run: node scripts/stack-smoke.mjs   (or: npm run stack:smoke)
//
// This is the S1 "does the integration point work" check: it loads the stack
// from node_modules (not the vendored src/) and asserts the platform helpers
// resolve the P2PTS home + VTA paths the way the app expects.
import assert from 'node:assert/strict';

const platform = await import('@p2p-trust-stack/core/platform/p2pts-home.js');
const appApi = await import('@p2p-trust-stack/app-api');

const home = platform.resolveP2ptsHome();
assert.ok(typeof home === 'string' && home.length > 0, 'resolveP2ptsHome() returns a path');

const paths = platform.getVtaPaths('Erika');
assert.equal(platform.VTA_DB_FILENAME, 'p2pts-database.db', 'VTA db filename constant');
assert.equal(platform.VTA_KEYSTORE_FILENAME, 'p2pts-keystore.db', 'VTA keystore filename constant');
assert.ok(paths.dbPath.endsWith('p2pts-database.db'), 'getVtaPaths().dbPath ends with the db filename');
assert.ok(paths.agentDir.includes('vta'), 'agent dir lives under vta/');

assert.equal(typeof appApi.createAgentStack, 'function', 'app-api exports createAgentStack');
assert.ok(Array.isArray(appApi.STACK_EVENTS), 'app-api exposes the closed event catalogue');

console.log('stack-smoke OK');
console.log('  P2PTS home   :', home);
console.log('  VTA db path  :', paths.dbPath);
console.log('  app-api      :', Object.keys(appApi).length, 'exports');
