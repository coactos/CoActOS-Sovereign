#!/usr/bin/env node
/**
 * CoActOS device shell — prepare the native builds (S3).
 *
 * Modeled on TrustStackers/agent-app-mobile/scripts/setup.mjs. Idempotent.
 *   1. install the embedded Node app's dependencies (www/nodejs) + argon2 shim
 *   2. point the Android build at the Node 24 runtime (once android/ exists)
 *   3. point the iOS build at the Node 24 runtime + C++20 (once ios/ exists, or --ios)
 *   4. patch the Capacitor Node.js plugin for C++20
 *   5. verify the assembled tree, then check the bridge protocol
 *
 * Usage: node scripts/setup.mjs [--ios]
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const NODE_APP = path.join(ROOT, 'www', 'nodejs');
const SHIM = path.join(ROOT, 'patches', 'argon2-shim');
const PLUGIN = path.join(ROOT, 'node_modules', '@capawesome', 'capacitor-nodejs');

/** Force the iOS steps even before `ios/` exists (used by `npm run ios:init`). */
const forceIos = process.argv.includes('--ios');

const run = (cmd, args, cwd) => execFileSync(cmd, args, { cwd, stdio: 'inherit' });
const rmrf = (target) => fs.rmSync(target, { recursive: true, force: true });
const step = (n, total, message) => console.log(`\n[${n}/${total}] ${message}`);

// ── The Node 24 runtimes (the plugin ships nodejs-mobile 18.20.4 — no node:sqlite) ──
const NODE24_ANDROID = {
  url: 'https://github.com/gmaclennan/nodejs-mobile/releases/download/v24.18.0-0/nodejs-mobile-android-24.18.0-0.zip',
  sha256: 'ceb86b0b8130006195a60cd37393ebe0fd665b644ce8d5674dfba1da65d3be28',
  major: 24,
};
const NODE24_IOS = {
  url: 'https://github.com/gmaclennan/nodejs-mobile/releases/download/v24.18.0-0/nodejs-mobile-ios-24.18.0-0.zip',
  sha256: '849526f5861a235e97d4ecc7a3272f1d6bb63d324716dbe1cc2bb5019992257a',
  major: 24,
};

const sha256 = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');

/** Node major of an extracted runtime, from its headers (existence is the wrong test). */
function installedNodeMajor(versionHeader) {
  try {
    const m = /^#define NODE_MAJOR_VERSION (\d+)/m.exec(fs.readFileSync(versionHeader, 'utf8'));
    return m ? Number(m[1]) : null;
  } catch { return null; }
}

// ── [1] embedded app deps + the pure-JS argon2 shim ──
function installNodeApp() {
  run('npm', ['install', '--no-audit', '--no-fund'], NODE_APP);
  const scope = path.join(NODE_APP, 'node_modules', '@node-rs');
  if (fs.existsSync(scope)) {
    for (const entry of fs.readdirSync(scope)) {
      if (entry === 'argon2' || entry.startsWith('argon2-')) rmrf(path.join(scope, entry));
    }
  }
  fs.mkdirSync(scope, { recursive: true });
  fs.cpSync(SHIM, path.join(scope, 'argon2'), { recursive: true });
  console.log('  installed www/nodejs deps; replaced @node-rs/argon2 with the pure-JS shim');
}

// ── [2] Android: pin the Node 24 runtime ──
/**
 * The plugin downloads its runtime at Gradle build time and caches it under a
 * FIXED directory name, re-extracting only when `<dir>/include` is missing. A
 * cache left over from the plugin's default (18.20.4) is silently reused, the
 * build succeeds, and the missing `node:sqlite` only shows up on the device.
 */
function evictStaleAndroidRuntimeCache() {
  const gradleHome = process.env.GRADLE_USER_HOME ?? path.join(os.homedir(), '.gradle');
  const cacheRoot = path.join(gradleHome, 'caches', 'capawesome-capacitor-nodejs');
  if (!fs.existsSync(cacheRoot)) return;
  for (const entry of fs.readdirSync(cacheRoot)) {
    if (!entry.endsWith('-android')) continue;
    const major = installedNodeMajor(path.join(cacheRoot, entry, 'include', 'node', 'node_version.h'));
    if (major !== null && major !== NODE24_ANDROID.major) {
      console.log(`  evicting the Gradle runtime cache (found Node ${major}, need ${NODE24_ANDROID.major})`);
      rmrf(cacheRoot);
      return;
    }
  }
}

function configureAndroidRuntime() {
  const gradle = path.join(ROOT, 'android', 'variables.gradle');
  if (!fs.existsSync(gradle)) {
    console.log('  android/variables.gradle not found — run `npx cap add android`, then re-run setup');
    return;
  }
  evictStaleAndroidRuntimeCache();
  const source = fs.readFileSync(gradle, 'utf8');
  if (source.includes('nodejsMobileAndroidUrl')) {
    console.log('  Android runtime already configured');
    return;
  }
  const close = source.lastIndexOf('}');
  if (close === -1) throw new Error('Unexpected variables.gradle layout.');
  const block = [
    '',
    '    // Node 24 runtime: the plugin defaults to nodejs-mobile 18.20.4, which has',
    '    // no `node:sqlite` — required by @p2p-trust-stack/core.',
    `    nodejsMobileAndroidUrl = '${NODE24_ANDROID.url}'`,
    `    nodejsMobileAndroidSha256 = '${NODE24_ANDROID.sha256}'`,
    '',
  ].join('\n');
  fs.writeFileSync(gradle, source.slice(0, close) + block + source.slice(close), 'utf8');
  console.log('  configured android/variables.gradle for the Node 24 runtime');
}

// ── [3] iOS: pin the Node 24 runtime + C++20 ──
/** The iOS runtime is a prebuilt NodeMobile.xcframework + headers, in the plugin's ios/libnode/. */
function configureIosRuntime() {
  const libnode = path.join(PLUGIN, 'ios', 'libnode');
  const versionHeader = path.join(libnode, 'include', 'node', 'node_version.h');
  if (installedNodeMajor(versionHeader) === NODE24_IOS.major) {
    console.log(`  iOS runtime already installed (Node ${NODE24_IOS.major})`);
  } else {
    const found = installedNodeMajor(versionHeader);
    if (fs.existsSync(libnode)) {
      console.log(`  replacing the iOS runtime${found ? ` (found Node ${found})` : ''}`);
      rmrf(libnode);
    }
    const cacheDir = path.join(os.homedir(), '.cache', 'coactos-device-shell');
    const zipFile = path.join(cacheDir, 'nodejs-mobile-ios-24.18.0-0.zip');
    fs.mkdirSync(cacheDir, { recursive: true });
    if (!fs.existsSync(zipFile)) run('curl', ['-fSL', NODE24_IOS.url, '-o', zipFile], ROOT);
    const actual = sha256(zipFile);
    if (actual !== NODE24_IOS.sha256) {
      rmrf(zipFile);
      throw new Error(`iOS runtime checksum mismatch:\n  expected ${NODE24_IOS.sha256}\n  got      ${actual}`);
    }
    fs.mkdirSync(libnode, { recursive: true });
    run('unzip', ['-q', '-o', zipFile, '-d', libnode], ROOT);
    console.log('  installed NodeMobile.xcframework + Node headers');
  }
  patchIosCxxStandard();
}

/** Node >= 22's V8 headers require C++20; the plugin's Package.swift declares .gnucxx17. */
function patchIosCxxStandard() {
  const manifest = path.join(PLUGIN, 'Package.swift');
  if (!fs.existsSync(manifest)) { console.log('  Package.swift not found (skip)'); return; }
  const source = fs.readFileSync(manifest, 'utf8');
  if (source.includes('.gnucxx20')) { console.log('  Package.swift already patched'); return; }
  if (!source.includes('cxxLanguageStandard: .gnucxx17')) {
    throw new Error('Unexpected Package.swift — cannot find "cxxLanguageStandard: .gnucxx17".');
  }
  fs.writeFileSync(manifest, source.replace('cxxLanguageStandard: .gnucxx17', 'cxxLanguageStandard: .gnucxx20'), 'utf8');
  console.log('  patched Package.swift for C++20');
}

// ── [4] Android plugin: C++20 ──
/**
 * Node >= 22's V8 headers hard-require C++20 (v8config.h: "C++20 or later
 * required."); the plugin's CMakeLists sets no standard, so the NDK clang
 * default (C++17) fails. `patches/capacitor-nodejs-cxx20.patch` is the same
 * change as a shareable diff (reported upstream).
 */
function patchPlugin() {
  const cmake = path.join(PLUGIN, 'android', 'CMakeLists.txt');
  if (!fs.existsSync(cmake)) {
    console.log('  plugin not installed yet — run `npm install` in device-shell first');
    return;
  }
  const source = fs.readFileSync(cmake, 'utf8');
  if (source.includes('CMAKE_CXX_STANDARD')) { console.log('  android/CMakeLists.txt already patched'); return; }
  const marker = 'project(capacitor-nodejs)';
  if (!source.includes(marker)) throw new Error(`Unexpected CMakeLists layout — cannot find "${marker}".`);
  const block = [
    '',
    '# Required for Node >= 22: its V8 headers need C++20. Upstream sets no',
    '# standard, so the NDK clang default (C++17) fails to compile them.',
    'set(CMAKE_CXX_STANDARD 20)',
    'set(CMAKE_CXX_STANDARD_REQUIRED ON)',
    'set(CMAKE_CXX_EXTENSIONS OFF)',
    '',
  ].join('\n');
  fs.writeFileSync(cmake, source.replace(marker, marker + '\n' + block), 'utf8');
  console.log('  patched android/CMakeLists.txt for C++20');
}

// ── [5] verify ──
function verify() {
  const shimPkg = JSON.parse(fs.readFileSync(path.join(NODE_APP, 'node_modules', '@node-rs', 'argon2', 'package.json'), 'utf8'));
  if (shimPkg.version !== '0.0.0-shim') throw new Error(`@node-rs/argon2 is not the shim (version ${shimPkg.version})`);
  console.log('  ok: @node-rs/argon2 is the shim');

  const bootstrap = path.join(NODE_APP, 'bootstrap.env');
  const relay = fs.existsSync(bootstrap) ? fs.readFileSync(bootstrap, 'utf8') : '';
  if (/^\s*BOOTSTRAP_SEED_HEX\s*=\s*\S/m.test(relay)) {
    throw new Error('bootstrap.env carries BOOTSTRAP_SEED_HEX — a client must hold no key material');
  }
  const relayHost = /^BOOTSTRAP_HOST=(.+)$/m.exec(relay)?.[1]?.trim();
  console.log(relayHost ? `  ok: bootstrap.env -> relay ${relayHost}` : '  ok: bootstrap.env empty (LAN-only, no relay)');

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
}

async function main() {
  const iosRequested = forceIos || fs.existsSync(path.join(ROOT, 'ios'));
  const steps = [
    ['Install www/nodejs deps + the argon2 shim', installNodeApp],
    ['Configure the Android runtime (Node 24)', configureAndroidRuntime],
    ...(iosRequested ? [['Configure the iOS runtime (Node 24 + C++20)', configureIosRuntime]] : []),
    ['Patch the Capacitor Node.js plugin (C++20)', patchPlugin],
    ['Verify the assembled tree', verify],
    ['Check the WebView <-> Node bridge protocol', () => run('npm', ['run', 'check-bridge'], ROOT)],
  ];
  console.log('Preparing the CoActOS device shell');
  for (let i = 0; i < steps.length; i += 1) {
    const [label, action] = steps[i];
    step(i + 1, steps.length, label);
    await action();
  }
  console.log('\nNext: npm run android:build  (or: npm run ios:init, then npm run ios:build)');
}

main().catch((err) => {
  console.error(`\nsetup failed: ${err && err.message ? err.message : err}`);
  process.exit(1);
});
