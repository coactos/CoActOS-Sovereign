/** The current organization's session and signed-in member, shared by all org pages. */
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import type { Me } from '@coactos/client-core';
import { openOrg, type OrgSession } from './session';
import { devicePushRegistration } from './push';
import { syncProfiles } from './profile-sync';
import { syncSkills } from './skill-sync';

interface OrgState {
  session: OrgSession | null;
  me: Me | null;
  error: string | null;
  /** Needs the person to sign in again (e.g. a linked browser was revoked). */
  signedOut: boolean;
  /** Unread notifications, kept current by a background long poll. */
  unreadNotifications: number;
  setUnreadNotifications(n: number): void;
  reload(): Promise<void>;
  /** The browser was decoupled / signed out; send the person back to sign in. */
  signOut(): void;
}

const Ctx = createContext<OrgState | null>(null);

export function OrgProvider({ instance, children }: { instance: string; children: ReactNode }) {
  const [session, setSession] = useState<OrgSession | null>(null);
  const [me, setMe] = useState<Me | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [signedOut, setSignedOut] = useState(false);
  const [unreadNotifications, setUnreadNotifications] = useState(0);
  const registeredPush = useRef(false);
  const signOut = useCallback(() => setSignedOut(true), []);

  const reload = useCallback(async () => {
    setError(null);
    try {
      const s = await openOrg(instance);
      setSession(s);
      setMe(await s.api.me(await s.token()));
      setSignedOut(false);
      // Opening an organization (which joining one ends with) brings its copy of your skills and profile up to date.
      void syncSkills(instance);
      void syncProfiles(instance);
      // Register this device for native push with this instance (once per mount).
      if (!registeredPush.current) {
        registeredPush.current = true;
        void (async () => {
          const reg = await devicePushRegistration();
          if (!reg) return;
          try { await s.api.registerPushToken(await s.token(), reg.token, reg.platform); } catch { /* best effort */ }
        })().catch(() => { /* never let push registration reject the session */ });
      }
    } catch (e) {
      setError((e as Error).message);
      if ((e as { status?: number }).status === 401 || /not linked/i.test((e as Error).message)) setSignedOut(true);
    }
  }, [instance]);

  useEffect(() => { void reload(); }, [reload]);

  // Live unread count: wait for news on the instance's live channel while the organization is open.
  useEffect(() => {
    if (!session || !me) return;
    let stopped = false;
    void (async () => {
      let cursors: { since: number; notificationsSince?: number } = { since: 0 };
      while (!stopped) {
        try {
          const r = await session.api.events(await session.token(), cursors, cursors.notificationsSince === undefined ? 0 : 25);
          if (stopped) break;
          setUnreadNotifications(r.unreadNotifications);
          cursors = { since: r.latestSeq, notificationsSince: r.latestNotification };
        } catch {
          await new Promise((ok) => setTimeout(ok, 5000));
        }
      }
    })();
    return () => { stopped = true; };
  }, [session, me]);

  return (
    <Ctx.Provider value={{ session, me, error, signedOut, unreadNotifications, setUnreadNotifications, reload, signOut }}>
      {children}
    </Ctx.Provider>
  );
}

export function useOrg(): OrgState {
  const v = useContext(Ctx);
  if (!v) throw new Error('useOrg must be used inside an organization page');
  return v;
}
