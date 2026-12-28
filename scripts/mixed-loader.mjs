/** Module loader for mixed-versions.mjs: the released tests, with either the app's or the server's code taken from this checkout. */
import { existsSync } from 'node:fs';
import { resolve as join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolve as plain } from '../test-loader.mjs';

const { MIXED_OLD: OLD, MIXED_NEW: NEW, MIXED_SIDE: SIDE } = process.env;

export async function resolve(specifier, context, nextResolve) {
  const parent = context.parentURL?.startsWith('file:') ? fileURLToPath(context.parentURL) : '';
  if (parent.startsWith(join(OLD, 'server/test')) || parent.startsWith(join(OLD, 'server/scripts'))) {
    // What a test takes from the packages is the app; what it takes from the server's own folder is the server.
    if (SIDE === 'app' && specifier.startsWith('@coactos/')) return nextResolve(specifier, { ...context, parentURL: pathToFileURL(join(NEW, 'server/test/x.ts')).href });
    const file = specifier.startsWith('.') ? join(parent, '..', specifier) : '';
    if (SIDE === 'server' && file.startsWith(join(OLD, 'server/src'))) {
      const now = file.replace(OLD, NEW);
      return nextResolve(pathToFileURL(!existsSync(now) ? now.replace(/\.js$/, '.ts') : now).href, context);
    }
  }
  return plain(specifier, context, nextResolve);
}
