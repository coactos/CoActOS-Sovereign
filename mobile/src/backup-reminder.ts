/** When to suggest a new backup, and what the file is called. */
const DAY = 86_400_000;
export const daysSince = (at: number, now: number): number => Math.max(0, Math.floor((now - at) / DAY));

export interface BackupStatus { madeAt: number | null; changed: boolean }
export type Reminder = 'none' | 'never' | 'changed' | 'old';

/** Gentle: nothing for a week after a change, and nothing at all while nothing has changed. */
export function backupReminder(s: BackupStatus, now: number): Reminder {
  if (s.madeAt === null) return 'never';
  if (!s.changed) return 'none';
  const days = daysSince(s.madeAt, now);
  return days >= 30 ? 'old' : days >= 7 ? 'changed' : 'none';
}

/** A new phone has little to lose in its first days. */
const FIRST_DAYS = 3;
/**
 * Whether to say so in the notifications. Less often than on the backup's own page: only when none was ever
 * made, or the last one is a month old and things changed since. `since` is when this phone began to
 * count; `later` is until when the person asked not to hear of it.
 */
export function backupDue(s: BackupStatus, now: number, since: number, later: number): boolean {
  if (now < later) return false;
  const r = backupReminder(s, now);
  return r === 'old' || (r === 'never' && daysSince(since, now) >= FIRST_DAYS);
}

export function lastBackupText(madeAt: number | null, now: number): string {
  if (madeAt === null) return 'No backup yet.';
  const days = daysSince(madeAt, now);
  return `Last backup: ${new Date(madeAt).toLocaleDateString()} (${days === 0 ? 'less than a day ago' : days === 1 ? '1 day ago' : `${days} days ago`}).`;
}

/** The date tells several files apart. It says nothing about whose it is. */
export const backupFileName = (madeAt: number): string => {
  const d = new Date(madeAt);
  const two = (n: number) => String(n).padStart(2, '0');
  return `CoActOS-backup-${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}.coactosbackup`;
};

/** What the share sheet reports. It never says which folder or drive, so `files` can still be this phone. */
export type Destination = 'copied' | 'airdrop' | 'files' | 'app';
export function destinationOf(activityType: string | undefined): Destination {
  if (/CopyToPasteboard/i.test(activityType ?? '')) return 'copied';
  if (/AirDrop/i.test(activityType ?? '')) return 'airdrop';
  if (/SaveToFiles/i.test(activityType ?? '')) return 'files';
  return 'app';
}
