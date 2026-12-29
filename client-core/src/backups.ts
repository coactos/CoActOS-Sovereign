/** What an organization's server knows of its backups, for its admins. The backups are made next to it (deploy/offsite-backup.sh), which tells it how each one went. */
export interface BackupStatus {
  /** 'none': it has never heard of one. 'late': the last good one is more than two days old, or none ever worked. */
  state: 'ok' | 'late' | 'none';
  /** The last one that arrived. `place` is such as "Amazon S3". */
  last: { at: string; place: string } | null;
  /** The last try, when it did not work and nothing has worked since. */
  failedAt: string | null;
  /** Since when it would have heard of one. */
  watchedSince: string;
  /** Whoever hosts it also looks after its backups. */
  hosted: boolean;
}
