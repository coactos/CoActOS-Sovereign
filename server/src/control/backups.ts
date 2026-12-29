/**
 * Are there backups of this server? They are made next to it, by deploy/offsite-backup.sh, which leaves word
 * here after each one. Admins see it, and are told once when backups stop: that is noticed too late otherwise.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { BackupStatus } from '@coactos/client-core/backups';
import type { Db } from '../db/sqlite.js';
import { IdentityError } from '../identity/member-identity.js';
import type { AuthedMember } from '../identity/member-service.js';
import type { NotificationService } from '../notifications/notification-service.js';

const HOUR = 3_600_000;
/** Two nights, and a while for one that takes long. */
const LATE_MS = 51 * HOUR;

export class BackupStatusService {
  readonly #dir: string | undefined;
  readonly #hosted: boolean;
  readonly #start = new Date().toISOString();
  /** Late at the last look too. A computer that wakes up is late for a moment, until its backup has run. */
  #lateBefore = false;

  constructor(dataDir: string | undefined, hosted: boolean) { this.#dir = dataDir; this.#hosted = hosted; }

  view(m: AuthedMember): BackupStatus {
    if (!m.isOrgAdmin) throw new IdentityError('Only organization admins can see the backups.', 403);
    return this.status();
  }

  status(now = Date.now()): BackupStatus {
    const last = this.#read('offsite-ok.json');
    const failed = this.#read('offsite-failed.json');
    const failedAt = failed && (!last || failed.at > last.at) ? failed.at : null;
    const state = last ? (now - Date.parse(last.at) > LATE_MS ? 'late' : 'ok') : failed ? 'late' : 'none';
    return { state, last, failedAt, watchedSince: this.#since(), hosted: this.#hosted };
  }

  /** Every hour. Tells the admins once, until a backup works again. */
  async check(db: Db, notifications: NotificationService, now = Date.now()): Promise<void> {
    try {
      const s = this.status(now);
      const late = s.state === 'late';
      const twice = late && this.#lateBefore;
      this.#lateBefore = late;
      if (!twice) return;
      const since = s.last ? Date.parse(s.last.at) / 1000 : 0;
      if ((await db.query("SELECT 1 FROM app.notifications WHERE kind = 'org.backup' AND created_at >= to_timestamp($1) LIMIT 1", [since])).rowCount) return;
      const admins = (await db.query('SELECT identity_uuid FROM app.members WHERE is_org_admin')).rows.map((r) => r.identity_uuid as string);
      await notifications.notify(admins, {
        kind: 'org.backup', link: 'backups',
        title: s.last ? 'Backups have stopped' : 'The backups don’t work yet',
        body: s.last ? `The last good backup is ${Math.floor((now - Date.parse(s.last.at)) / (24 * HOUR))} days old.` : 'No backup has arrived so far.',
      });
    } catch (e) { console.warn('[backups] could not check:', (e as Error).message); }
  }

  #read(file: string): { at: string; place: string } | null {
    if (!this.#dir) return null;
    try {
      const j = JSON.parse(readFileSync(join(this.#dir, file), 'utf8')) as { at?: unknown; place?: unknown };
      const at = Date.parse(String(j.at));
      return Number.isNaN(at) ? null : { at: new Date(at).toISOString(), place: String(j.place ?? '').slice(0, 60) };
    } catch { return null; }
  }

  /** The first start that could have heard of one. */
  #since(): string {
    if (!this.#dir) return this.#start;
    const file = join(this.#dir, 'offsite-since');
    try { const t = Date.parse(readFileSync(file, 'utf8').trim()); if (!Number.isNaN(t)) return new Date(t).toISOString(); } catch { /* not yet */ }
    try { writeFileSync(file, this.#start); } catch { /* asked again next time */ }
    return this.#start;
  }
}
