/** The current organization's session and signed-in member, shared by all org pages. */
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import type { Me } from '@coactos/client-core';
import { openOrg, type OrgSession } from './session';

interface OrgState {
  session: OrgSession | null;
  me: Me | null;
  error: string | null;
  /** Needs the person to sign in again (e.g. a linked browser was revoked). */
  signedOut: boolean;
  reload(): Promise<void>;
}

const Ctx = createContext<OrgState | null>(null);

export function OrgProvider({ instance, children }: { instance: string; children: ReactNode }) {
  const [session, setSession] = useState<OrgSession | null>(null);
  const [me, setMe] = useState<Me | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [signedOut, setSignedOut] = useState(false);

  const reload = useCallback(async () => {
    setError(null);
    try {
      const s = await openOrg(instance);
      setSession(s);
      setMe(await s.api.me(await s.token()));
      setSignedOut(false);
    } catch (e) {
      setError((e as Error).message);
      if ((e as { status?: number }).status === 401 || /not linked/i.test((e as Error).message)) setSignedOut(true);
    }
  }, [instance]);

  useEffect(() => { void reload(); }, [reload]);

  return <Ctx.Provider value={{ session, me, error, signedOut, reload }}>{children}</Ctx.Provider>;
}

export function useOrg(): OrgState {
  const v = useContext(Ctx);
  if (!v) throw new Error('useOrg must be used inside an organization page');
  return v;
}
