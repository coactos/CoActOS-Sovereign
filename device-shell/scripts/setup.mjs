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
import { jdkAdvice, resolveJdk, SUPPORTED_MAJORS } from './java-home.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const NODE_APP = path.join(ROOT, 'www', 'nodejs');
const SHIM = path.join(ROOT, 'patches', 'argon2-shim');
const NOISE_CRYPTO_PATCH = path.join(ROOT, 'patches', 'libp2p-noise-crypto');
const PLUGIN = path.join(ROOT, 'node_modules', '@capawesome', 'capacitor-nodejs');

/** Force the iOS steps even before `ios/` exists (used by `npm run ios:init`). */
const forceIos = process.argv.includes('--ios');

const run = (cmd, args, cwd) => execFileSync(cmd, args, { cwd, stdio: 'inherit' });
const rmrf = (target) => fs.rmSync(target, { recursive: true, force: true });
const step = (n, total, message) => console.log(`\n[${n}/${total}] ${message}`);

/** Download a URL with curl's own retry/resume (GitHub + Google Maven throttle on this link). */
function resumableDownload(url, out, { tries = 40 } = {}) {
  fs.mkdirSync(path.dirname(out), { recursive: true });
  for (let i = 0; i < tries; i += 1) {
    try {
      execFileSync('curl', ['-fsSL', '--retry', '4', '--retry-all-errors', '--retry-delay', '2',
        '-C', '-', '--speed-limit', '20000', '--speed-time', '20', url, '-o', out], { stdio: 'inherit' });
      return;
    } catch { /* keep the partial file; -C - resumes it next try */ }
  }
  throw new Error(`gave up downloading ${url}`);
}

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

// ── [1] embedded app deps + the pure-JS argon2 + noise-crypto shims ──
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
  // WASM-free noise crypto: the nodejs-mobile iOS runtime has no `WebAssembly`,
  // and `@chainsafe/libp2p-noise`'s Node entry instantiates its WASM `@chainsafe/as-*`
  // crypto at import. Use the package's own browser entry (pure `@noble/*`) instead.
  const noiseCrypto = path.join(NODE_APP, 'node_modules', '@chainsafe', 'libp2p-noise', 'dist', 'src', 'crypto', 'index.js');
  fs.cpSync(path.join(NOISE_CRYPTO_PATCH, 'index.js'), noiseCrypto);
  console.log('  installed www/nodejs deps; argon2 shim + WASM-free noise crypto applied');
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
    if (!fs.existsSync(zipFile)) {
      // Resumable + retried; the Android runtime download showed GitHub can truncate.
      run('curl', ['-fSL', '--retry', '5', '--retry-delay', '2', '-C', '-', NODE24_IOS.url, '-o', zipFile], ROOT);
    }
    const actual = sha256(zipFile);
    if (actual !== NODE24_IOS.sha256) {
      rmrf(zipFile);
      throw new Error(`iOS runtime checksum mismatch:\n  expected ${NODE24_IOS.sha256}\n  got      ${actual}`);
    }
    fs.mkdirSync(libnode, { recursive: true });
    run('unzip', ['-q', '-o', zipFile, '-d', libnode], ROOT);
    console.log('  installed NodeMobile.xcframework + Node headers');
  }
  // Apple refuses an app whose frameworks use certain functions without saying why; this one comes without the file.
  const framework = path.join(libnode, 'NodeMobile.xcframework');
  for (const part of fs.readdirSync(framework)) {
    const inside = path.join(framework, part, 'NodeMobile.framework');
    if (fs.existsSync(inside)) fs.copyFileSync(path.join(ROOT, 'patches', 'ios-privacy', 'NodeMobile.xcprivacy'), path.join(inside, 'PrivacyInfo.xcprivacy'));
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

// ── [3b] Android: pin the NDK (never download one) ──
/**
 * With no `ndkVersion` set, AGP uses the default for its release and — when that
 * exact version is not installed — fetches the SDK repository manifest to
 * download it. On a locked-down or flaky link that fetch fails and the build
 * stalls in a retry loop ("Still waiting for package manifests to be fetched
 * remotely"). Pinning the newest NDK that IS installed removes the download.
 */
const compareNumeric = (a, b) => {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return d;
  }
  return 0;
};

/** AGP 8.13's NDK major; a newer major is not what the plugin's native build targets. */
const AGP_DEFAULT_NDK_MAJOR = 27;

function installedNdkVersion() {
  const sdk = process.env.ANDROID_HOME ?? process.env.ANDROID_SDK_ROOT
    ?? path.join(os.homedir(), 'Library', 'Android', 'sdk');
  const ndkDir = path.join(sdk, 'ndk');
  if (!fs.existsSync(ndkDir)) return null;
  const versions = fs.readdirSync(ndkDir).filter((v) => /^\d+\.\d+\.\d+$/.test(v)).sort(compareNumeric);
  if (versions.length === 0) return null;
  const preferred = versions.filter((v) => v.startsWith(`${AGP_DEFAULT_NDK_MAJOR}.`));
  return preferred.at(-1) ?? versions.at(-1);
}

function configureAndroidNdk() {
  const appGradle = path.join(ROOT, 'android', 'app', 'build.gradle');
  const rootGradle = path.join(ROOT, 'android', 'build.gradle');
  const vars = path.join(ROOT, 'android', 'variables.gradle');
  if (!fs.existsSync(appGradle)) {
    console.log('  android/ not present yet — run `npx cap add android`, then re-run setup');
    return;
  }
  const ndk = installedNdkVersion();
  if (!ndk) {
    console.log('  no NDK under $ANDROID_HOME/ndk — AGP will use its default (and may download one)');
    return;
  }

  let src = fs.readFileSync(vars, 'utf8');
  const ndkLine = /(\n\s*ndkVersion\s*=\s*')[^']*(')/;
  if (ndkLine.test(src)) {
    src = src.replace(ndkLine, `$1${ndk}$2`); // keep an existing pin in sync
  } else {
    const close = src.lastIndexOf('}');
    src = `${src.slice(0, close)}    ndkVersion = '${ndk}'\n${src.slice(close)}`;
  }
  fs.writeFileSync(vars, src, 'utf8');

  // The app module reads it from rootProject.ext.
  let app = fs.readFileSync(appGradle, 'utf8');
  if (!/ndkVersion/.test(app)) {
    app = app.replace(/(\n\s*compileSdk[^\n]*\n)/, `$1        ndkVersion rootProject.ext.ndkVersion\n`);
    fs.writeFileSync(appGradle, app, 'utf8');
  }

  // Plugin modules set none, so force it for every Android subproject.
  let root = fs.readFileSync(rootGradle, 'utf8');
  if (!/ndkVersion/.test(root)) {
    root += `
// CoActOS: pin every Android module to an installed NDK so AGP never fetches an
// SDK repo manifest to download the NDK it would otherwise default to.
subprojects {
    afterEvaluate { project ->
        if (project.hasProperty('android')) {
            project.android.ndkVersion = rootProject.ext.ndkVersion
        }
    }
}
`;
    fs.writeFileSync(rootGradle, root, 'utf8');
  }
  console.log(`  pinned ndkVersion ${ndk} (installed locally; no SDK download)`);
}

// ── [3c] pre-seed the lint jars AGP resolves during the assemble build ──
/**
 * `:capacitor-android:extractDebugAnnotations` resolves three sizeable jars from
 * dl.google.com (intellij-core, kotlin-compiler, lint-checks). On a throttled link
 * Gradle's own downloader "Read timed out"s and fails the whole APK build right at
 * the end. We fetch them here (resumable, retried) into android/local-m2 and list
 * that directory FIRST, so the assemble build resolves them offline.
 * Versions match the pinned AGP 8.13.0 (lint 31.13.0).
 */
const GOOGLE_MAVEN = 'https://dl.google.com/dl/android/maven2';
const LINT_DEPS = [
  'com/android/tools/lint/lint-checks/31.13.0/lint-checks-31.13.0',
  'com/android/tools/external/com-intellij/intellij-core/31.13.0/intellij-core-31.13.0',
  'com/android/tools/external/com-intellij/kotlin-compiler/31.13.0/kotlin-compiler-31.13.0',
];

function ensureOfflineLintDeps() {
  const buildGradle = path.join(ROOT, 'android', 'build.gradle');
  if (!fs.existsSync(buildGradle)) {
    console.log('  android/ not present yet — run `npx cap add android`, then re-run setup');
    return;
  }
  const localM2 = path.join(ROOT, 'android', 'local-m2');
  for (const rel of LINT_DEPS) {
    for (const ext of ['jar', 'pom']) {
      const out = path.join(localM2, `${rel}.${ext}`);
      if (fs.existsSync(out) && fs.statSync(out).size > 0) continue;
      resumableDownload(`${GOOGLE_MAVEN}/${rel}.${ext}`, out);
    }
  }
  for (const rel of LINT_DEPS) run('unzip', ['-tq', path.join(localM2, `${rel}.jar`)], ROOT);
  const repo = `maven { url = uri('${localM2}') }`;
  let src = fs.readFileSync(buildGradle, 'utf8');
  if (!src.includes(repo)) {
    src = src.replace(/(allprojects\s*\{\s*\n\s*repositories\s*\{)/, `$1\n        ${repo}`);
    fs.writeFileSync(buildGradle, src, 'utf8');
  }
  console.log('  lint deps seeded in android/local-m2 (offline) and listed first in allprojects');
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

/**
 * Pin the JDK Gradle builds with, so the machine's *default* JDK cannot break the build.
 *
 * This is not cosmetic: the build needs JDK 21, and on a machine whose default `java`
 * is 25 the build dies while evaluating `settings.gradle` with
 * "BUG! … Unsupported class file major version 69" — which reads like a Gradle or plugin
 * bug and is really the JDK. `scripts/gradle.mjs` sets one for `npm run android:build`;
 * writing `org.gradle.java.home` here means a hand-run `./gradlew` gets it too.
 *
 * Android Studio does not read that property: it uses the Java it ships with unless the
 * project says otherwise. `gradle/gradle-daemon-jvm.properties` is Gradle's own way to say
 * it (8.8+), and Android Studio follows it, so both are written.
 */
async function pinGradleJdk() {
  const props = path.join(ROOT, 'android', 'gradle.properties');
  if (!fs.existsSync(props)) {
    console.log('  android/gradle.properties not found — run `npx cap add android`, then re-run setup');
    return;
  }
  const jdk = resolveJdk();
  fs.writeFileSync(
    path.join(ROOT, 'android', 'gradle', 'gradle-daemon-jvm.properties'),
    `# Written by scripts/setup.mjs: the Java version Gradle and Android Studio build with.\ntoolchainVersion=${SUPPORTED_MAJORS[0]}\n`,
  );
  let src = fs.readFileSync(props, 'utf8').replace(/\n?# CoActOS: the JDK Gradle builds with[\s\S]*?org\.gradle\.java\.home=[^\n]*\n?/g, '\n');
  if (!jdk) {
    fs.writeFileSync(props, src);
    console.log(`  no JDK 21 found — \`npm run android:build\` will stop and say so\n${jdkAdvice()}`);
    return;
  }
  if (/^org\.gradle\.java\.home=/m.test(src)) {
    fs.writeFileSync(props, src);
    console.log(`  android/gradle.properties already pins org.gradle.java.home (found JDK ${jdk.major})`);
    return;
  }
  src = `${src.replace(/\s*$/, '')}\n\n# CoActOS: the JDK Gradle builds with (Capacitor needs 21; a JDK 25 fails\n# in settings.gradle with "Unsupported class file major version 69").\norg.gradle.java.home=${jdk.home}\n`;
  fs.writeFileSync(props, src);
  console.log(`  pinned Gradle to JDK ${jdk.major} (${jdk.home})`);
}

async function main() {
  const iosRequested = forceIos || fs.existsSync(path.join(ROOT, 'ios'));
  const steps = [
    ['Install www/nodejs deps + the argon2 shim', installNodeApp],
    ['Configure the Android runtime (Node 24)', configureAndroidRuntime],
    ['Pin the Android NDK for the native build', configureAndroidNdk],
    ['Pin the JDK Gradle builds with (21)', pinGradleJdk],
    ['Pre-seed Google Maven lint deps (offline build)', ensureOfflineLintDeps],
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
