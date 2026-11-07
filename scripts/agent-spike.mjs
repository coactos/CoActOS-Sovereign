// S3 spike: can the published P2P Trust Stack run as a headless "device agent"
// (create a VTA + expose the TrustStack domains) inside a plain Node process?
// This is the foundation for the embedded-Node CoActOS device.
//   node scripts/agent-spike.mjs
import { createAgentStack, createNodeHost } from '@p2p-trust-stack/app-api';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const home = mkdtempSync(join(tmpdir(), 'p2pts-spike-'));
const host = createNodeHost({ home });

const stack = await createAgentStack({ host, agent: { name: 'spike', passphrase: 'correct horse battery staple' } });
await stack.start();

const me = await stack.identity.current();
console.log('VTA did:', me?.did);
const oobi = await stack.relationships.oobi();
console.log('OOBI:', typeof oobi?.oobi === 'string' ? oobi.oobi.slice(0, 48) : oobi);
console.log('identity/relationships/credentials/communities domains present:',
  ['identity', 'relationships', 'credentials', 'communities', 'profiles', 'contexts', 'delegations']
    .every((d) => d in stack));

await stack.stop();
process.exit(0);
