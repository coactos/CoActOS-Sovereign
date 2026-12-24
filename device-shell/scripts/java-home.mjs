/**
 * Which JDK the Android build may run on.
 *
 * It has to be **JDK 21**. Capacitor 8 compiles its Android code for Java 21, so an older
 * JDK stops with "invalid source release: 21". A JDK 25 fails while *evaluating* `settings.gradle`, with a message that says nothing about Java:
 *
 *     BUG! exception in phase 'semantic analysis' in source unit '_BuildScript_'
 *     Unsupported class file major version 69
 *
 * (69 is Java 25 — the class-file version, not a Gradle or plugin problem.) So rather
 * than trusting whatever `java` happens to be first on PATH, the shell resolves a JDK it
 * knows works and pins it: `scripts/gradle.mjs` runs the wrapper with it, and
 * `scripts/setup.mjs` writes it into the generated `android/` project (`pinGradleJdk`), so
 * a hand-run `./gradlew` and Android Studio are fine too.
 *
 * Override with `COACTOS_JAVA_HOME=/path/to/jdk` (a JDK 21).
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

/** The majors that can build the app. The release workflow installs the same one. */
export const SUPPORTED_MAJORS = [21];

/** Major version of a JDK home, from its `release` file (or `java -version` as a fallback). */
export function jdkMajor(home) {
  try {
    const release = fs.readFileSync(path.join(home, 'release'), 'utf8');
    const m = /JAVA_VERSION="(\d+)/.exec(release);
    if (m) return Number(m[1]);
  } catch { /* not a JDK home, or no release file */ }
  try {
    const out = execFileSync(path.join(home, 'bin', 'java'), ['-version'], { stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' });
    const m = /version "(\d+)/.exec(out);
    return m ? Number(m[1]) : null;
  } catch {
    return null;
  }
}

/** macOS: ask `java_home` for a specific major (it returns nothing usable when absent). */
function macJavaHome(major) {
  try {
    const out = execFileSync('/usr/libexec/java_home', [`-v`, String(major)], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    return out || null;
  } catch {
    return null;
  }
}

/** Candidate JDK homes, most preferred first, for a machine we have never seen. */
function candidates() {
  const out = [];
  if (process.env.COACTOS_JAVA_HOME) out.push(process.env.COACTOS_JAVA_HOME);
  if (process.env.JAVA_HOME) out.push(process.env.JAVA_HOME);
  if (process.platform === 'darwin') {
    for (const major of SUPPORTED_MAJORS) {
      const home = macJavaHome(major);
      if (home) out.push(home);
    }
    for (const major of SUPPORTED_MAJORS) {
      out.push(`/opt/homebrew/opt/openjdk@${major}/libexec/openjdk.jdk/Contents/Home`);
      out.push(`/usr/local/opt/openjdk@${major}/libexec/openjdk.jdk/Contents/Home`);
      out.push(`/Library/Java/JavaVirtualMachines/temurin-${major}.jdk/Contents/Home`);
    }
    // Homebrew Cellar paths carry the patch version, so glob them.
    for (const root of ['/opt/homebrew/Cellar', '/usr/local/Cellar']) {
      try {
        for (const entry of fs.readdirSync(root).filter((d) => /^openjdk(@\d+)?$/.test(d))) {
          const versionsDir = path.join(root, entry);
          for (const v of fs.readdirSync(versionsDir)) {
            out.push(path.join(versionsDir, v, 'libexec', 'openjdk.jdk', 'Contents', 'Home'));
          }
        }
      } catch { /* no Homebrew there */ }
    }
  } else {
    for (const major of SUPPORTED_MAJORS) {
      out.push(`/usr/lib/jvm/java-${major}-openjdk`, `/usr/lib/jvm/java-${major}-openjdk-amd64`, `/usr/lib/jvm/temurin-${major}-jdk-amd64`);
    }
  }
  return out;
}

/**
 * The JDK to build with, or null when this machine has no JDK 21.
 * Returns `{ home, major }`.
 */
export function resolveJdk() {
  for (const home of candidates()) {
    if (!home || !fs.existsSync(path.join(home, 'bin', 'java'))) continue;
    const major = jdkMajor(home);
    if (major && SUPPORTED_MAJORS.includes(major)) return { home, major };
  }
  return null;
}

/** What to tell someone whose machine has no usable JDK. */
export function jdkAdvice() {
  return [
    'The Android build needs JDK 21: Capacitor compiles for Java 21, and a JDK 25 fails',
    'while evaluating settings.gradle with "Unsupported class file major version 69".',
    '',
    process.platform === 'darwin'
      ? '  brew install openjdk@21        # or point COACTOS_JAVA_HOME at an existing JDK 21'
      : '  sudo apt install openjdk-21-jdk   # or point COACTOS_JAVA_HOME at an existing JDK 21',
    '',
    'Then re-run this command. `npm run setup` pins the JDK it finds into',
    'android/gradle.properties, so a plain `./gradlew` works afterwards too.',
  ].join('\n');
}
