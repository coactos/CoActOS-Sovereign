// Runs the TypeScript directory server directly (Node's built-in type
// stripping), mirroring server/bin/start.mjs.
import { register } from 'node:module';

register('../../test-loader.mjs', import.meta.url);
await import('../src/index.ts');