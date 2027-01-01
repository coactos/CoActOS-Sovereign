/** Connections made over an organization, without meeting: what is waiting there, and finishing what both have signed. */
import type { ConnectionSession } from '@coactos/client-core';
import { getDevice } from './device';
import { knownOrgs } from './session';

/** Requests there, sorted by who has to act. Ones that both have signed are finished on this phone first. */
export async function connectionRequests(org: string): Promise<{ toAnswer: ConnectionSession[]; waiting: ConnectionSession[]; /** Confirmed here; the other phone has yet to complete it. */ underway: string[]; finished: number }> {
  const { client } = await getDevice();
  const { sessions } = await client.client(org).pendingConnections(await client.accessToken(org));
  let finished = 0;
  for (const s of sessions) if (s.status === 'accepted') { await client.syncConnection(org, s.id); finished++; }
  const open = sessions.filter((s) => s.method === 'relayed' && s.status === 'requested' && s.peer);
  return { toAnswer: open.filter((s) => s.you === 'responder'), waiting: open.filter((s) => s.you === 'initiator'), underway: sessions.flatMap((s) => (s.status === 'accepted' && s.peer ? [s.peer.did] : [])), finished };
}

/** Finish everywhere. An organization that cannot be reached now is tried again the next time. Says whether anything moved. */
export async function finishConnections(): Promise<boolean> {
  const moved = await Promise.all((await knownOrgs()).map((o) => connectionRequests(o.url).then((r) => r.finished > 0, () => false)));
  return moved.includes(true);
}
