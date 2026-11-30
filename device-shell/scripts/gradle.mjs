#!/usr/bin/env node
/**
 * Run the Android Gradle wrapper on a JDK it can actually use.
 *
 *   node scripts/gradle.mjs assembleDebug        # what `npm run android:build` calls
 *   node scripts/gradle.mjs --version            # check the toolchain resolves
 *
 * Why this exists: with no `JAVA_HOME` set, Gradle takes whatever `java` is first on
 * PATH. On a machine whose default JDK is 25 (Homebrew's, typically) the build dies while
 * evaluating `settings.gradle` — "Unsupported class file major version 69" — which looks
 * like a Gradle or plugin bug and is really just the JDK. `scripts/java-home.mjs` resolves
 * a JDK 17–21 and this runs the wrapper with it, so `npm run android:build` works whatever
 * the shell's default is. Override with `COACTOS_JAVA_HOME`.
 */
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { jdkAdvice, resolveJdk } from './java-home.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
if (!args.length) {
  console.error('usage: node scripts/gradle.mjs <gradle task…>');
  process.exit(2);
}

const jdk = resolveJdk();
if (!jdk) {
  console.error(`\nNo JDK 17–21 found.\n\n${jdkAdvice()}\n`);
  process.exit(1);
}

const androidDir = path.join(ROOT, 'android');
if (!existsSync(path.join(androidDir, 'gradlew'))) {
  console.error('android/ has no gradlew — run `npx cap add android` first.');
  process.exit(1);
}

console.log(`\nGradle on JDK ${jdk.major} (${jdk.home})`);
try {
  execFileSync(path.join(androidDir, 'gradlew'), args, {
    cwd: androidDir,
    stdio: 'inherit',
    env: { ...process.env, JAVA_HOME: jdk.home },
  });
} catch (err) {
  process.exit(typeof err.status === 'number' ? err.status : 1);
}
