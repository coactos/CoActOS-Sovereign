/**
 * Development helper: complete instance setup (or join via an invite) without
 * the phone app, using the same device stack the app uses.
 *
 *   npm run dev-enroll -w @coactos/server -- '<coactos://setup?... or coactos://join?... link>' "Your Name"
 *
 * The VTA it creates is throwaway: its keys exist only in this process. Use it
 * to exercise a deployment, never for a real organization.
 * Set NODE_TLS_REJECT_UNAUTHORIZED=0 when testing against Caddy's local CA.
 */
import { deviceWithVta } from './device-sim.ts';

const [link, name = 'Dev Admin'] = process.argv.slice(2);
if (!link) {
  console.error('usage: dev-enroll <coactos://setup?... | coactos://join?... link> [name]');
  process.exit(2);
}

const device = await deviceWithVta(name);
const joined = await device.client.useLink(link, name);
const me = await device.client.client(joined.instance).me(await device.client.accessToken(joined.instance));
console.log(`${name} (${device.did}) is now ${joined.role === 'founding_admin' ? 'founding admin' : 'a member'} of "${joined.orgName}".`);
console.log(`Signed in: ${me.displayName}${me.isOrgAdmin ? ' (org admin)' : ''} @ ${me.org.domain}`);
if (process.argv.includes('--invite') && me.isOrgAdmin) {
  const invite = await device.client.client(joined.instance).createInvite(await device.client.accessToken(joined.instance), { maxUses: 5 });
  console.log(`Invite link (5 uses, until ${invite.expiresAt}): ${invite.joinUrl}`);
}
