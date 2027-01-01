/** The people known through the Spaces one is in, without having met them in person. */
import type { Relationship } from './connections';
import { profile } from './profile';
import { spaces } from './spaces';

export interface SpacePeer { did: string; name: string; /** The Spaces shared with them. */ spaces: string[] }

/** `met` are left out: they are connections of their own. */
export async function knownThroughSpaces(met: readonly Relationship[]): Promise<SpacePeer[]> {
  const me = await profile.identity();
  const leaveOut = new Set<string>([me?.did ?? '', ...met.map((p) => p.remoteDid)]);
  const found = new Map<string, SpacePeer>();
  for (const sp of await spaces.list()) {
    if (!sp.did) continue;
    try {
      for (const m of (await spaces.detail(sp.did)).members) {
        if (!m.did || leaveOut.has(m.did)) continue;
        const peer = found.get(m.did);
        if (peer) { if (!peer.spaces.includes(sp.name)) peer.spaces.push(sp.name); } else found.set(m.did, { did: m.did, name: m.name, spaces: [sp.name] });
      }
    } catch { /* a Space that cannot be read contributes nothing here */ }
  }
  return [...found.values()].sort((a, b) => a.name.localeCompare(b.name));
}
