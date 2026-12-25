// Runs the TypeScript agent service directly, as server/bin/start.mjs does.
import { register } from 'node:module';

register('../../test-loader.mjs', import.meta.url);
await import('../src/cli.ts');
