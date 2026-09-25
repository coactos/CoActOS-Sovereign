/**
 * Load data for a screen from the organization session; reload after changes
 * and whenever the screen comes back into focus (e.g. returning from a form).
 */
import { useCallback, useState } from 'react';
import { useFocusEffect } from 'expo-router';
import { useOrg } from './org-context';
import type { OrgSession } from './session';

export function useLoad<T>(load: (s: OrgSession, token: string) => Promise<T>, deps: unknown[]) {
  const { session } = useOrg();
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    if (!session) return;
    setError(null);
    try {
      setData(await load(session, await session.token()));
    } catch (e) {
      setError((e as Error).message);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session, ...deps]);

  useFocusEffect(useCallback(() => { void reload(); }, [reload]));

  /** Run a change, then reload; returns false (and shows the error) on failure. */
  const act = useCallback(async (fn: (s: OrgSession, token: string) => Promise<unknown>) => {
    if (!session) return false;
    setError(null);
    try {
      await fn(session, await session.token());
      await reload();
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    }
  }, [session, reload]);

  return { data, error, reload, act, session };
}
