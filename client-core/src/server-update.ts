/** Updating an organization's server, as its admins see it. The server passes on what its host says (control/src/updates.ts). */
export type ServerUpdateStep = 'waiting' | 'fetch' | 'copy' | 'start' | 'back';

export interface ServerUpdate {
  /** Can it be updated from here? Not when it is on a computer of its own, or its host can't be asked. */
  hosted: boolean;
  version: string;
  /** Null: nothing newer. */
  newest: string | null;
  /** One of `releases` fixes something that puts the organization at risk. */
  security: boolean;
  /** What it does not have yet, newest first. */
  releases: Array<{ version: string; date: string; security: boolean; notes: string[] }>;
  /** The latest update, under way or over. */
  job: { from: string; to: string; state: 'running' | 'done' | 'failed'; step: ServerUpdateStep; startedAt: number; endedAt: number | null; error: string | null; /** It started at night, by itself. Since 1.0.16. */ automatic?: boolean } | null;
  /** Whether it updates itself at night, and on whose clock. Security releases always do. Missing when its host doesn't offer that. */
  nightly?: { on: boolean; timeZone: string } | null;
}
