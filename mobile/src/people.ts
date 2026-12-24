/** Names and icons of everyone in an organization, fetched once and shared by every icon on screen. */
import { useContext, useEffect, useSyncExternalStore } from 'react';
import type { MemberIcon } from '@coactos/client-core';
import { OrgContext } from './org-context';
import type { OrgSession } from './session';

export interface Person { did: string; displayName: string; icon: MemberIcon }

const FRESH_FOR = 60_000;
const directories = new Map<string, { at: number; people: ReadonlyMap<string, Person>; loading: boolean }>();
const listeners = new Set<() => void>();
const NOBODY: ReadonlyMap<string, Person> = new Map();

async function load(s: OrgSession, force = false) {
  const cur = directories.get(s.instance);
  if (cur && !force && (cur.loading || Date.now() - cur.at < FRESH_FOR)) return;
  directories.set(s.instance, { at: cur?.at ?? 0, people: cur?.people ?? NOBODY, loading: true });
  let people = cur?.people ?? NOBODY;
  // A server from before icons has no such list: everyone keeps their initials.
  try { people = new Map((await s.api.people(await s.token())).people.map((p) => [p.did, p])); } catch { /* as above */ }
  directories.set(s.instance, { at: Date.now(), people, loading: false });
  for (const l of listeners) l();
}

/** After changing your own icon or name. */
export const refreshPeople = (s: OrgSession): Promise<void> => load(s, true);

/** Everyone in the organization this page belongs to; empty outside one. */
export function usePeople(): ReadonlyMap<string, Person> {
  const session = useContext(OrgContext)?.session ?? null;
  useEffect(() => { if (session) void load(session); }, [session]);
  const read = () => (session ? directories.get(session.instance)?.people ?? NOBODY : NOBODY);
  return useSyncExternalStore((l) => { listeners.add(l); return () => { listeners.delete(l); }; }, read, read);
}
