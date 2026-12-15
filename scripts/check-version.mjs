// Guards the single-source-of-truth version: the VERSION constant in
// client-core/src/version.ts must match the root package.json version.
// Run in CI (and locally) via `npm run check:version`.
import { readFileSync } from 'node:fs';

const rootPkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const src = readFileSync(new URL('../client-core/src/version.ts', import.meta.url), 'utf8');
const match = src.match(/export const VERSION = '([^']+)'/);

if (!match) {
  console.error('check-version: could not find `export const VERSION` in client-core/src/version.ts');
  process.exit(1);
}

if (match[1] !== rootPkg.version) {
  console.error(`check-version: version mismatch — client-core/src/version.ts=${match[1]} vs package.json=${rootPkg.version}`);
  process.exit(1);
}

console.log(`check-version: ${match[1]} OK`);