// Runs the TypeScript server directly (Node's built-in type stripping). The
// loader maps nodenext-style `./x.js` specifiers to `./x.ts`, as in the tests.
import { register } from 'node:module';

register('../../test-loader.mjs', import.meta.url);
await import('../src/index.ts');
