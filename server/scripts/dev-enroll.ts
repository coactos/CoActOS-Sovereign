/**
 * Development helper: complete instance setup without the phone app.
 *
 *   npm run dev-enroll -w @coactos/server -- '<coactos://setup?... link from the setup page>' "Your Name"
 *
 * The VTA it creates is throwaway: its private key exists only in this
 * process. Use it to exercise a deployment, never for a real organization.
 * Set NODE_TLS_REJECT_UNAUTHORIZED=0 when testing against Caddy's local CA.
 */
import { createSimulatedVta, encodeLog, parseEnrollUrl, signStatement } from './device-sim.ts';
import { setupStatement } from '../src/setup/setup-service.ts';

const [enrollUrl, name = 'Dev Admin'] = process.argv.slice(2);
if (!enrollUrl) {
  console.error('usage: dev-enroll <coactos://setup?... link> [name]');
  process.exit(2);
}

const { instance, token } = parseEnrollUrl(enrollUrl);
const challengeRes = await fetch(`${instance}/setup/challenge?token=${encodeURIComponent(token)}`);
const challenge = await challengeRes.json();
if (!challengeRes.ok) throw new Error(`challenge failed: ${challenge.error}`);

const vta = await createSimulatedVta();
const statement = setupStatement(challenge.domain, challenge.nonce, vta.did);
const res = await fetch(`${instance}/setup/enroll`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ token, did: vta.did, name, rotationLog: encodeLog(vta), signature: signStatement(vta, statement) }),
});
const out = await res.json();
if (!res.ok) throw new Error(`enroll failed (${res.status}): ${out.error}`);
console.log(`Enrolled ${name} (${vta.did}) as founding admin of "${out.orgName}".`);
console.log(`Org VTN: ${out.vtnDid}`);
