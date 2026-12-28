// The text of a release on GitHub, from releases.json: node scripts/release-notes.mjs 1.0.12
import { readFileSync } from 'node:fs';

const r = JSON.parse(readFileSync(new URL('../releases.json', import.meta.url), 'utf8')).find((x) => x.version === process.argv[2]);
if (!r) { console.error(`release-notes: releases.json says nothing about ${process.argv[2]}`); process.exit(1); }
console.log([...(r.security ? ['**Security release.** Update as soon as you can.', ''] : []), ...r.notes.map((n) => `- ${n}`)].join('\n'));
