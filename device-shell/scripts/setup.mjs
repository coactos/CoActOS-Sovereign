#!/usr/bin/env node
/**
 * CoActOS device shell — prepare the native builds (S3).
 *
 * Modeled on TrustStackers/agent-app-mobile/scripts/setup.mjs. Idempotent.
 *   1. install the embedded Node app's dependencies (www/nodejs)
 *   2. replace the native @node-rs/argon2 with the pure-JS shim
 *   3. point the Android build at the Node 24 runtime (once android/ exists)
 *   4. verify: the shim + a stack smoke import (create a VTA)
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const NODE_APP = path.join(ROOT, 'www', 'nodejs');
const SHIM = path.join(ROOT, 'patches', 'argon2-shim');

const run = (cmd, args, cwd) => execFileSync(cmd, args, { cwd, stdio: 'inherit' });
const rmrf = (t) => fs.rmSync(t, { recursive: true, force: true });

function installNodeApp() {
  console.log('\n[1] install www/nodejs dependencies');
  run('npm', ['install', '--no-audit', '--no-fund'], NODE_APP);

  const scope = path.join(NODE_APP, 'node_modules', '@node-rs');
  if (fs.existsSync(scope)) {
    for (const entry of fs.readdirSync(scope)) {
      if (entry === 'argon2' || entry.startsWith('argon2-')) rmrf(path.join(scope, entry));
    }
  }
  fs.mkdirSync(scope, { recursive: true });
  fs.cpSync(SHIM, path.join(scope, 'argon2'), { recursive: true });
  console.log('  replaced @node-rs/argon2 with the pure-JS shim');
}

function patchPlugin() {
  console.log('\n[2] patch the Capacitor Node.js plugin (C++20 for the Node 24 runtime)');
  const pluginDir = path.join(ROOT, 'node_modules', '@capawesome', 'capacitor-nodejs');
  if (!fs.existsSync(pluginDir)) {
    console.log('  plugin not installed yet — run `npm install` in device-shell first, then re-run setup');
    return;
  }
  const patchFile = path.join(ROOT, 'patches', 'capacitor-nodejs-cxx20.patch');
  try {
    execFileSync('patch', ['-p1', '-N', '-i', patchFile], { cwd: pluginDir, stdio: 'inherit' });
    console.log('  applied patches/capacitor-nodejs-cxx20.patch');
  } catch {
    console.log('  (patch already applied, or failed — inspect node_modules/@capawesome/capacitor-nodejs/android/CMakeLists.txt)');
  }
}

// The plugin embeds nodejs-mobile 18.20.4 (no node:sqlite). Point the Gradle build
// at a revived Node 24 runtime. NOTE: confirm the exact Gradle variable names in
// @capawesome/capacitor-nodejs's android build (agent-app-mobile/scripts/setup.mjs
// sets them) — they are project properties read at Gradle build time.
const NODE24 = {
  url: 'https://github.com/gmaclennan/nodejs-mobile/releases/download/v24.18.0-0/nodejs-mobile-android-24.18.0-0.zip',
  sha256: 'ceb86b0b8130006195a60cd37393ebe0fd665b644ce8d5674dfba1da65d3be28',
};
function configureAndroidRuntime() {
  const vars = path.join(ROOT, 'android', 'variables.gradle');
  if (!fs.existsSync(vars)) {
    console.log('\n[2] android/ not present yet — run `npm run android:init`, then re-run setup');
    return;
  }
  console.log('\n[2] pin the Android Node 24 runtime');
  let src = fs.readFileSync(vars, 'utf8');
  const set = (k, v) => {
    const re = new RegExp(`^\\s*${k}\\s*=.*$`, 'm');
    src = re.test(src) ? src.replace(re, `${k} = ${v}`) : `${src.trimEnd()}\n${k} = ${v}\n`;
  };
  set('nodejsMobileRuntimeUrl', `"${NODE24.url}"`);
  set('nodejsMobileRuntimeSha256', `"${NODE24.sha256}"`);
  fs.writeFileSync(vars, src);
  console.log('  set nodejsMobileRuntimeUrl + nodejsMobileRuntimeSha256');
}

function verify() {
  console.log('\n[3] verify');
  const shimPkg = JSON.parse(fs.readFileSync(path.join(NODE_APP, 'node_modules', '@node-rs', 'argon2', 'package.json'), 'utf8'));
  if (shimPkg.version !== '0.0.0-shim') throw new Error(`@node-rs/argon2 is not the shim (version ${shimPkg.version})`);
  console.log('  ok: @node-rs/argon2 is the shim');

  const smoke = `
    const { createAgentStack, createNodeHost, API_VERSION } = await import('@p2p-trust-stack/app-api');
    const { mkdtempSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const home = mkdtempSync(join(tmpdir(), 'coactos-setup-'));
    const stack = await createAgentStack({ host: createNodeHost({ home }), agent: { name: 'setup', passphrase: 'correct horse battery staple' } });
    await stack.start();
    const me = await stack.identity.current();
    await stack.stop();
    if (!me || !me.did) throw new Error('no VTA created');
    console.log('  ok: app-api ' + API_VERSION + ' -> VTA ' + me.did.slice(0, 28));
  `;
  run(process.execPath, ['--input-type=module', '-e', smoke], NODE_APP);
  console.log('\nnext: npm run android:init (once), then npm run android:build');
}

console.log('Preparing the CoActOS device shell');
installNodeApp();
patchPlugin();
configureAndroidRuntime();
verify();
