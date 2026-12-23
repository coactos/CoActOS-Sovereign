/**
 * A person's skills. They belong to the person: the phone keeps them (Personal
 * Space) and sends each organization the ones that organization may see. Each
 * send is the whole visible set, so a skill that was hidden or removed goes away
 * there with the next one.
 */
export const SKILL_LEVELS = ['learning', 'beginner', 'mid', 'expert'] as const;
export type SkillLevel = (typeof SKILL_LEVELS)[number];
export const SKILL_LEVEL_LABELS: Record<SkillLevel, string> = { learning: 'Learning', beginner: 'Beginner', mid: 'Mid', expert: 'Expert' };
export const isSkillLevel = (v: unknown): v is SkillLevel => (SKILL_LEVELS as readonly unknown[]).includes(v);

/** Two names are the same skill when these are equal (case and spacing do not count). */
export const skillKey = (name: string): string => name.normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase();

export interface SharedSkill { uuid: string; name: string; description: string; category: string; mastery: SkillLevel }

/**
 * What one organization may see, as of `revision`: the phone's own counter, which
 * grows with every change. 0 means the person has never recorded a skill.
 */
export interface SkillSnapshot { revision: number; skills: SharedSkill[] }

export type SkillSyncOutcome = 'synced' | 'pending' | 'nothing';

export interface SkillSyncPorts {
  /** Read what `org` may see. Must fail rather than return an empty set it is not sure of. */
  snapshot(org: string): Promise<SkillSnapshot>;
  send(org: string, snapshot: SkillSnapshot): Promise<{ applied: boolean; revision: number }>;
  record(org: string, outcome: { revision: number } | { error: string }): Promise<void>;
  timeoutMs?: number;
}

/** Sends a person's skills to their organizations, each on its own: one that fails or hangs holds up no other. */
export class SkillSync {
  readonly #ports: SkillSyncPorts;
  readonly #last = new Map<string, Promise<SkillSyncOutcome>>();
  readonly #waiting = new Map<string, Promise<SkillSyncOutcome>>();
  constructor(ports: SkillSyncPorts) { this.#ports = ports; }

  async sync(orgs: string[]): Promise<Map<string, SkillSyncOutcome>> {
    const unique = [...new Set(orgs)];
    const outcomes = await Promise.all(unique.map((o) => this.#queue(o)));
    return new Map(unique.map((o, i) => [o, outcomes[i]]));
  }

  /** One send at a time per organization; a change made during one is picked up by the next. */
  #queue(org: string): Promise<SkillSyncOutcome> {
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

  async #run(org: string): Promise<SkillSyncOutcome> {
    try {
      const s = await this.#ports.snapshot(org);
      if (!s || !Number.isSafeInteger(s.revision) || !Array.isArray(s.skills)) throw new Error('Your skills could not be read.');
      if (s.revision === 0) return 'nothing';
      const skills = s.skills.map(({ uuid, name, description, category, mastery }) => ({ uuid, name, description, category, mastery }));
      const r = await withTimeout(this.#ports.send(org, { revision: s.revision, skills }), this.#ports.timeoutMs ?? 20_000);
      if (!r.applied) throw new Error('This organization already has a newer copy of your skills.');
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
