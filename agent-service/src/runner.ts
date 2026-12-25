/**
 * What actually runs the AI. The service decides when an agent works and how much it may
 * spend; a runner starts the work somewhere, says how it is going, and stops it. Claude Managed
 * Agents is the first one (claude-runner.ts).
 */
export interface Job {
  /** The run's own id, which the runner attaches to the work so that `find` can get it back. */
  runId: string;
  name: string;
  model: string;
  /** Whoever added the agent wrote these. */
  instructions: string;
  /** An agent that already exists at the runner, used with its own model and instructions. */
  existing: string | null;
  /** The websites it may search and read: some, any of them, or none. */
  web: string[] | 'any' | 'none';
  /** Where its CoActOS tools are, and what `signIn` returned. */
  door: string;
  access: Access;
  message: string;
  limitCents: number;
}

/** What a runner needs to remember of an agent's sign-in. It is not secret. */
export type Access = Record<string, string>;

export type Progress =
  | { state: 'working' }
  /** `limit`: it stopped because it had spent what it may. `cents` null: the cost is not known, so all it was allowed is counted. */
  | { state: 'done' | 'limit' | 'failed'; cents: number | null; error?: string };

export interface Runner {
  /** Give the runner a sign-in for the agent door, or a fresh one in its place. */
  signIn(name: string, door: string, token: string, before: Access | null): Promise<Access>;
  /** Start working and return a reference to the work. */
  start(job: Job): Promise<string>;
  /** The work that was started for this run, if there is any. */
  find(runId: string): Promise<string | null>;
  check(ref: string): Promise<Progress>;
  /** Ask it to stop. `check` says when it has. */
  stop(ref: string): Promise<void>;
  /** Delete the runner's record of finished work. */
  clear(ref: string): Promise<void>;
  /** The agent is gone: delete its sign-in. */
  forget(access: Access): Promise<void>;
}
