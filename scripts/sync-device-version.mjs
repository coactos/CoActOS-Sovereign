// Sync the device-shell native version identifiers from the single source of
// truth, client-core/src/version.ts (the repo-wide SemVer).
//
//   npm run sync:device-version    # at the repo root
//
// The device-shell `android/` and `ios/` projects are generated and gitignored,
// so this is a *build-time* step: run it after `cap add <platform>` and before
// the Gradle/Xcode build. It is also wired into `device-shell`'s `sync` /
// `ios:sync` scripts, which run it after `cap sync`.
//
// versionCode scheme: major*10000 + minor*100 + patch (monotonic while
// minor < 100 and patch < 100).
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');
/** The platform projects are generated, so either one may be missing (CI makes only Android). */
const updateIfExists = (rel, change) => {
  const p = new URL(`../${rel}`, import.meta.url);
  if (!existsSync(p)) return false;
  writeFileSync(p, change(read(rel)));
  return true;
};

const versionSrc = read('client-core/src/version.ts');
const m = versionSrc.match(/export const VERSION = '([^']+)'/);
if (!m) throw new Error('VERSION not found in client-core/src/version.ts');

const version = m[1];
const parts = version.split('.').map((n) => parseInt(n, 10));
if (parts.length !== 3 || parts.some((n) => !Number.isInteger(n))) {
  throw new Error(`VERSION "${version}" is not SemVer x.y.z`);
}
const [major, minor, patch] = parts;
if (minor > 99 || patch > 99) throw new Error(`VERSION "${version}" breaks the versionCode scheme (minor/patch must be < 100)`);
const versionCode = major * 10000 + minor * 100 + patch;

const wrote = [];

// Android (applicationId org.coactos.sovereign; versionName/versionCode follow VERSION).
const gradleRel = 'device-shell/android/app/build.gradle';
if (updateIfExists(gradleRel, (s) => s
  .replace(/\bversionCode\s+\d+/, `versionCode ${versionCode}`)
  .replace(/versionName\s+"[^"]*"/, `versionName "${version}"`))) {
  wrote.push('android');
}

// iOS (CFBundleShortVersionString = MARKETING_VERSION; CFBundleVersion = CURRENT_PROJECT_VERSION).
const pbxRel = 'device-shell/ios/App/App.xcodeproj/project.pbxproj';
if (updateIfExists(pbxRel, (s) => s
  .replace(/CURRENT_PROJECT_VERSION = \d+;/g, `CURRENT_PROJECT_VERSION = ${versionCode};`)
  .replace(/MARKETING_VERSION = [^;]+;/g, `MARKETING_VERSION = ${version};`))) {
  wrote.push('ios');
}

if (wrote.length) {
  console.log(`sync-device-version: ${version} (versionCode ${versionCode}) written to ${wrote.join(' + ')}`);
} else {
  console.warn(`sync-device-version: ${version} (code ${versionCode}) — no android/ or ios/ project generated yet (run 'cap add' first).`);
}