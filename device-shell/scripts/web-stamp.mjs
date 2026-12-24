/**
 * Whether the exported screens in `www/` are from the code that is here now.
 *
 * The app is two halves built apart: the screens (`build:web`) and the agent, which is
 * copied as it is. Old screens with a new agent ask it for things in a way it no longer
 * takes, so `build:web` leaves a stamp, and a sync exports again when it does not match.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/** What ends up in the screens. */
const SOURCES = ['mobile/src', 'mobile/assets', 'mobile/app.json', 'mobile/metro.config.js', 'mobile/package.json', 'client-core/src', 'app-core/src', 'vta-core/src', 'package-lock.json'];
const STAMP = 'web-build.json';

export function sourceHash(repo) {
  const hash = createHash('sha256');
  const add = (rel) => {
    const full = path.join(repo, rel);
    if (!fs.existsSync(full)) return;
    if (fs.statSync(full).isDirectory()) {
      for (const name of fs.readdirSync(full).sort()) if (name !== '.DS_Store') add(`${rel}/${name}`);
    } else hash.update(`${rel}\0`).update(fs.readFileSync(full)).update('\0');
  };
  SOURCES.forEach(add);
  return hash.digest('hex');
}

export const writeStamp = (repo, www, sources) => fs.writeFileSync(path.join(www, STAMP), JSON.stringify({ sources }));

export function isCurrent(repo, www) {
  try { return JSON.parse(fs.readFileSync(path.join(www, STAMP), 'utf8')).sources === sourceHash(repo); } catch { return false; }
}
