/** How the backups of an organization's server are told to its admins. */
import type { BackupStatus } from '@coactos/client-core';

const DAY = 86_400_000;
export const BACKUP_GUIDE = 'https://github.com/coactos/CoActOS-Sovereign/blob/main/deploy/BACKUPS.md';

export const whenIt = (at: string): string => new Date(at).toLocaleString(undefined, { weekday: 'long', day: 'numeric', month: 'long', hour: 'numeric', minute: '2-digit' });

/** The card in the Lobby, or null when there is nothing to do. `once` is for a card that stays away when closed. */
export function backupCard(b: BackupStatus, name: string, now = Date.now()): { title: string; body: string; once: boolean } | null {
  if (b.state === 'late') {
    const days = b.last ? Math.floor((now - Date.parse(b.last.at)) / DAY) : 0;
    const who = b.hosted ? ' Tell whoever hosts it.' : '';
    return b.last
      ? { title: `Backups of ${name} have stopped`, body: `The last good one is ${days} days old. If its server broke now, everything since then would be lost.${who}`, once: false }
      : { title: `Backups of ${name} don’t work yet`, body: `They are set up, but none has arrived.${who}`, once: false };
  }
  // Two days are enough to set them up, or for the first night to pass.
  if (b.state === 'none' && !b.hosted && now - Date.parse(b.watchedSince) > 2 * DAY) {
    return { title: `${name} has no backups`, body: 'If its server broke, everything in it would be lost. Setting up a copy every night takes about fifteen minutes.', once: true };
  }
  return null;
}
