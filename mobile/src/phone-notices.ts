/** What the phone itself has to say in the notifications: a backup that is due. Organizations know nothing of it. */
import { useSyncExternalStore } from 'react';
import { appLock } from './app-lock';
import { backupStatus } from './backup';
import { backupDue, daysSince, type BackupStatus } from './backup-reminder';
import { inDeviceShell } from './device-bridge';

const SINCE = 'coactos.backup-since';
const LATER = 'coactos.backup-later';
const OFF = 'coactos.backup-reminders-off';
const WEEK = 7 * 86_400_000;
/** Finding out reads everything that would be in a backup, so not with every page. */
const AGAIN = 10 * 60_000;

export interface PhoneNotice { title: string; body: string }
let notice: PhoneNotice | null = null;
let looked = 0;
const listeners = new Set<() => void>();
function publish(next: PhoneNotice | null) {
  if (next?.title === notice?.title && next?.body === notice?.body) return;
  notice = next;
  for (const l of listeners) l();
}

const wordsFor = (s: BackupStatus, now: number): PhoneNotice => (s.madeAt === null
  ? { title: 'Make your first backup', body: 'If this phone is lost, your documents, links and skills are lost with it.' }
  : { title: 'Time for a new backup', body: `Your last one is ${daysSince(s.madeAt, now)} days old, and things have changed since.` });

/** Look again whether a backup is due. `now` after something changed about it. */
export async function checkPhone(soon = false): Promise<void> {
  if (!inDeviceShell() || !appLock.isUnlocked()) return;
  const now = Date.now();
  if (!soon && now - looked < AGAIN) return;
  looked = now;
  if (backupReminders.off()) return publish(null);
  const since = Number(localStorage.getItem(SINCE)) || now;
  if (since === now) localStorage.setItem(SINCE, String(now));
  try {
    const s = await backupStatus();
    publish(backupDue(s, now, since, Number(localStorage.getItem(LATER)) || 0) ? wordsFor(s, now) : null);
  } catch { /* looked at again later */ }
}

/** Not again for a week. */
export function remindLater(): void { localStorage.setItem(LATER, String(Date.now() + WEEK)); publish(null); }

export const backupReminders = {
  off: (): boolean => localStorage.getItem(OFF) === '1',
  set(on: boolean): void { if (on) localStorage.removeItem(OFF); else localStorage.setItem(OFF, '1'); void checkPhone(true); },
};

export function usePhoneNotice(): PhoneNotice | null {
  return useSyncExternalStore((l) => { listeners.add(l); return () => { listeners.delete(l); }; }, () => notice, () => notice);
}
