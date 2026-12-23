/**
 * A person's skills. They belong to the person: the phone keeps them (Personal
 * Space) and sends each organization the ones that organization may see. Each
 * send is the whole visible set, so a skill that was hidden or removed goes away
 * there with the next one.
 */
import { OrgSync, type SyncOutcome } from './org-sync.js';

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

export type SkillSyncOutcome = SyncOutcome;

export interface SkillSyncPorts {
  /** Read what `org` may see. Must fail rather than return an empty set it is not sure of. */
  snapshot(org: string): Promise<SkillSnapshot>;
  send(org: string, snapshot: SkillSnapshot): Promise<{ applied: boolean; revision: number }>;
  record(org: string, outcome: { revision: number } | { error: string }): Promise<void>;
  timeoutMs?: number;
}

/** Sends a person's skills to their organizations. */
export class SkillSync extends OrgSync<SkillSnapshot> {
  constructor(ports: SkillSyncPorts) {
    super({
      ...ports,
      newerThere: 'This organization already has a newer copy of your skills.',
      snapshot: async (org) => {
        const s = await ports.snapshot(org);
        if (!s || !Number.isSafeInteger(s.revision) || !Array.isArray(s.skills)) throw new Error('Your skills could not be read.');
        if (s.revision === 0) return null;
        return { revision: s.revision, skills: s.skills.map(({ uuid, name, description, category, mastery }) => ({ uuid, name, description, category, mastery })) };
      },
    });
  }
}
