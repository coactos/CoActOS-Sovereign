/**
 * Keeps a copy of something the phone holds up to date in each organization. The phone
 * has the original; every send is the whole of what that organization may see.
 */
export type SyncOutcome = 'synced' | 'pending' | 'nothing';

export interface OrgSyncPorts<S extends { revision: number }> {
  /** What `org` may see now, or null when there is nothing to send. Must fail rather than return something it is not sure of. */
  snapshot(org: string): Promise<S | null>;
  send(org: string, snapshot: S): Promise<{ applied: boolean; revision: number }>;
  record(org: string, outcome: { revision: number } | { error: string }): Promise<void>;
  /** Shown when the organization holds something newer than this. */
  newerThere: string;
  timeoutMs?: number;
}

/** Each organization is on its own: one that fails or hangs holds up no other. */
export class OrgSync<S extends { revision: number }> {
  readonly #ports: OrgSyncPorts<S>;
  readonly #last = new Map<string, Promise<SyncOutcome>>();
  readonly #waiting = new Map<string, Promise<SyncOutcome>>();
  constructor(ports: OrgSyncPorts<S>) { this.#ports = ports; }

  async sync(orgs: string[]): Promise<Map<string, SyncOutcome>> {
    const unique = [...new Set(orgs)];
    const outcomes = await Promise.all(unique.map((o) => this.#queue(o)));
    return new Map(unique.map((o, i) => [o, outcomes[i]]));
  }

  /** One send at a time per organization; a change made during one is picked up by the next. */
  #queue(org: string): Promise<SyncOutcome> {
    const waiting = this.#waiting.get(org);
    if (waiting) return waiting;
    const run = (this.#last.get(org) ?? Promise.resolve()).then(() => {
      this.#waiting.delete(org);
      return this.#run(org);
    });
    this.#waiting.set(org, run);
    this.#last.set(org, run);
    return run;
  }

  async #run(org: string): Promise<SyncOutcome> {
    try {
      const s = await this.#ports.snapshot(org);
      if (!s) return 'nothing';
      const r = await withTimeout(this.#ports.send(org, s), this.#ports.timeoutMs ?? 20_000);
      if (!r.applied) throw new Error(this.#ports.newerThere);
      await this.#ports.record(org, { revision: s.revision });
      return 'synced';
    } catch (e) {
      await this.#ports.record(org, { error: (e as Error).message }).catch(() => { /* still pending: nothing was marked as sent */ });
      return 'pending';
    }
  }
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  return Promise.race([
    p, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('The organization did not answer in time.')), ms); }),
  ]).finally(() => clearTimeout(timer));
}
