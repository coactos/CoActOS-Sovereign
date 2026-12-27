#!/usr/bin/env node
/**
 * The key the Android app is signed with, and signed builds.
 *
 *   npm run android:key       # once, ever: make the key
 *   npm run android:release   # a signed .apk to install, and the .aab for Google Play
 *
 * Android installs an update only if it is signed with the same key as the app already there. A lost
 * key means that everyone has to uninstall, which removes their identity from the phone. So the key
 * lives outside the repository, in ~/CoActOS-keys, and needs a copy somewhere else. Its password is
 * random and kept in the macOS keychain; builds read it from there, and it is never printed.
 *
 * Elsewhere (CI), set COACTOS_ANDROID_KEYSTORE and COACTOS_ANDROID_KEYSTORE_PASSWORD instead.
 */
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { jdkAdvice, resolveJdk } from './java-home.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ALIAS = 'coactos';
const SERVICE = process.env.COACTOS_ANDROID_KEYCHAIN_ITEM || 'CoActOS Android signing key';
const KEYSTORE = resolve(process.env.COACTOS_ANDROID_KEYSTORE || join(homedir(), 'CoActOS-keys', 'coactos-android.p12'));

const stop = (message) => { console.error(`\n${message}\n`); process.exit(1); };
const jdk = resolveJdk() ?? stop(`No JDK 21 found.\n\n${jdkAdvice()}`);
const keytool = (args, password, stdio = 'pipe') => execFileSync(join(jdk.home, 'bin', 'keytool'), args, { env: { ...process.env, COACTOS_KS: password }, encoding: 'utf8', stdio });

function storedPassword() {
  if (process.env.COACTOS_ANDROID_KEYSTORE_PASSWORD) return process.env.COACTOS_ANDROID_KEYSTORE_PASSWORD;
  if (process.platform !== 'darwin') return null;
  try {
    return execFileSync('security', ['find-generic-password', '-a', ALIAS, '-s', SERVICE, '-w'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() || null;
  } catch { return null; }
}

/** SHA-256 of the certificate: what Google and Android call the app's signature. Not a secret. */
function fingerprint(password) {
  const text = keytool(['-list', '-v', '-keystore', KEYSTORE, '-alias', ALIAS, '-storepass:env', 'COACTOS_KS'], password);
  return /SHA256:\s*([0-9A-F:]+)/.exec(text)?.[1] ?? stop('The key could not be read.');
}

function createKey() {
  if (existsSync(KEYSTORE)) stop(`There is already a key at ${KEYSTORE}. It is not replaced: apps signed with it could no longer be updated.`);
  if (storedPassword()) stop(`The keychain already holds "${SERVICE}", but there is no key at ${KEYSTORE}. Put your copy of the key back there. Do not make a new one.`);
  if (process.platform !== 'darwin') stop('Make the key on a Mac, where its password goes into the keychain.');
  const password = randomBytes(24).toString('base64url');
  // Kept first, so there is never a key whose password is lost. Through stdin, so it is on no command line.
  execFileSync('security', ['-i'], { input: `add-generic-password -a "${ALIAS}" -s "${SERVICE}" -w "${password}"\n`, stdio: ['pipe', 'ignore', 'inherit'] });
  if (storedPassword() !== password) stop('The password could not be stored in the keychain, so no key was made.');
  mkdirSync(dirname(KEYSTORE), { recursive: true, mode: 0o700 });
  const mask = process.umask(0o077);
  keytool(['-genkeypair', '-keystore', KEYSTORE, '-storetype', 'PKCS12', '-alias', ALIAS, '-keyalg', 'RSA', '-keysize', '4096', '-validity', '10950',
    '-dname', 'CN=CoActOS', '-storepass:env', 'COACTOS_KS'], password);
  process.umask(mask);
  console.log(`
The key is made: ${KEYSTORE}
Its password is in the keychain, as "${SERVICE}".

Now make copies, because nobody can replace this key:
  1. Copy the file to a drive that is not this Mac.
  2. Run: open -a "Keychain Access"   (macOS keeps it out of the Applications folder)
     Search for "${SERVICE}", show the password and save it in your
     password manager.

Fingerprint (not secret): ${fingerprint(password)}
`);
}

/** The generated project takes the key from the environment, so nothing about it is written into the project. */
function patchGradle() {
  const file = join(ROOT, 'android', 'app', 'build.gradle');
  let s = readFileSync(file, 'utf8');
  if (s.includes('COACTOS_SIGN_FILE')) return;
  const before = s;
  s = s.replace(/^( *)buildTypes \{\n( *)release \{\n/m, (_, a, b) => `${a}signingConfigs {
${b}release {
${b}    storeFile file(System.getenv('COACTOS_SIGN_FILE') ?: 'no-signing-key')
${b}    storePassword System.getenv('COACTOS_SIGN_PASSWORD')
${b}    keyAlias '${ALIAS}'
${b}    keyPassword System.getenv('COACTOS_SIGN_PASSWORD')
${b}}
${a}}
${a}buildTypes {
${b}release {
${b}    // Without a key (as in CI) the build stays unsigned.
${b}    if (System.getenv('COACTOS_SIGN_FILE')) signingConfig signingConfigs.release
`);
  if (s === before) stop('android/app/build.gradle has no release build type where it was expected.');
  writeFileSync(file, s);
}

function apksigner(args) {
  const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT || join(homedir(), 'Library', 'Android', 'sdk');
  const tools = join(sdk, 'build-tools');
  const newest = existsSync(tools) ? readdirSync(tools).filter((d) => existsSync(join(tools, d, 'apksigner'))).sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).at(-1) : null;
  if (!newest) stop(`No apksigner under ${tools}. Install the Android build tools, or set ANDROID_HOME.`);
  return execFileSync(join(tools, newest, 'apksigner'), args, { encoding: 'utf8', env: { ...process.env, JAVA_HOME: jdk.home } });
}

function release() {
  if (!existsSync(KEYSTORE)) stop(`There is no key at ${KEYSTORE}. If you never made one, run: npm run android:key`);
  const password = storedPassword() ?? stop(`The keychain has no "${SERVICE}".`);
  const expected = fingerprint(password);
  execFileSync('npm', ['run', 'sync'], { cwd: ROOT, stdio: 'inherit' });
  patchGradle();
  execFileSync(process.execPath, [join(ROOT, 'scripts', 'gradle.mjs'), 'assembleRelease', 'bundleRelease'], {
    cwd: ROOT, stdio: 'inherit', env: { ...process.env, COACTOS_SIGN_FILE: KEYSTORE, COACTOS_SIGN_PASSWORD: password },
  });
  const outputs = join(ROOT, 'android', 'app', 'build', 'outputs');
  const apk = join(outputs, 'apk', 'release', 'app-release.apk');
  const signed = /certificate SHA-256 digest: ([0-9a-f]+)/.exec(apksigner(['verify', '--print-certs', apk]))?.[1];
  if (signed?.toUpperCase() !== expected.replaceAll(':', '')) stop('The app is not signed with this key.');
  const version = /versionName "([^"]+)"/.exec(readFileSync(join(ROOT, 'android', 'app', 'build.gradle'), 'utf8'))[1];
  const dir = join(ROOT, 'release');
  mkdirSync(dir, { recursive: true });
  copyFileSync(apk, join(dir, `CoActOS-${version}.apk`));
  copyFileSync(join(outputs, 'bundle', 'release', 'app-release.aab'), join(dir, `CoActOS-${version}.aab`));
  console.log(`\nSigned with ${expected}\n  to install:      ${join(dir, `CoActOS-${version}.apk`)}\n  for Google Play: ${join(dir, `CoActOS-${version}.aab`)}\n`);
}

const command = process.argv[2];
if (command === 'key') createKey();
else if (command === 'release') release();
else stop('usage: node scripts/android-signing.mjs key|release');
