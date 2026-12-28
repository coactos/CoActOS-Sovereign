/**
 * Recognition: what others say someone contributed to finished work they shared.
 *
 * The system judges nothing. One person who was there says what someone did, and it counts once
 * another who was there agrees. Badges are worked out from that and give no permissions.
 */
export type WorkKind = 'project' | 'task' | 'role';
export const WORK_LABELS: Readonly<Record<WorkKind, string>> = { project: 'Project', task: 'Task', role: 'Role' };

/** How long someone holds a role before it can be recognized, and how long a recognition waits for agreement. */
export const ROLE_DAYS = 30;
export const WAITING_DAYS = 60;

export interface RecognizedPerson { did: string; displayName: string; agent: boolean }

/** Finished work the viewer took part in, with those they can still recognize for it. */
export interface FinishedWork {
  kind: WorkKind;
  id: string;
  name: string;
  circleName: string | null;
  /** Null for a role that is still held. */
  finishedAt: string | null;
  people: Array<RecognizedPerson & { skills: string[] }>;
}

export interface WaitingRecognition {
  id: string;
  person: RecognizedPerson;
  work: { kind: WorkKind; name: string; circleName: string | null };
  note: string;
  skill: string;
  by: string;
  createdAt: string;
}

export interface RecognitionDesk {
  /** Others wait for the viewer to agree. */
  waiting: WaitingRecognition[];
  /** The viewer's own, that nobody has agreed with yet. */
  yours: WaitingRecognition[];
  finished: FinishedWork[];
}

export interface NewRecognition { kind: WorkKind; workId: string; did: string; note: string; skill?: string }

/** One recognition on someone's card. For work in a group the viewer is not in, only its kind and the number of people. */
export interface Recognition {
  id: string;
  kind: WorkKind;
  at: string;
  /** How many people stand behind it. */
  people: number;
  open: { name: string; circleName: string | null; note: string; skill: string; by: string[]; /** The viewer may add their name. */ canAgree: boolean } | null;
  hidden: boolean;
}

export interface EarnedBadge { key: string; label: string; why: string }

export interface MemberRecognition {
  badges: EarnedBadge[];
  recognitions: Recognition[];
  /** The viewer decides what is shown: it is about them, or about their AI agent. */
  yours: boolean;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * The badges that recognitions add up to. Each asks for different work and different people, so that
 * a few friends or one big job are not enough.
 */
export function badgesFrom(all: ReadonlyArray<{ kind: WorkKind; skill: string; by: readonly string[] }>): EarnedBadge[] {
  const out: EarnedBadge[] = [];
  const add = (key: string, label: string, of: typeof all, works: number, people: number, what: (n: number) => string) => {
    const by = new Set(of.flatMap((r) => r.by)).size;
    if (of.length >= works && by >= people) out.push({ key, label, why: `Recognized for ${what(of.length)} by ${plural(by, 'person', 'people')}` });
  };
  const work = (n: number) => `${plural(n, 'piece')} of work`;
  add('recognized', 'Recognized', all, 1, 2, work);
  add('steady', 'Steady contributor', all, 5, 4, work);
  add('projects', 'Project builder', all.filter((r) => r.kind === 'project'), 3, 4, (n) => plural(n, 'project'));
  add('role', 'Role well held', all.filter((r) => r.kind === 'role'), 1, 3, (n) => plural(n, 'role'));
  const skills = new Map<string, Array<(typeof all)[number]>>();
  for (const r of all) if (r.skill) { const k = r.skill.toLowerCase(); skills.set(k, [...skills.get(k) ?? [], r]); }
  for (const [k, of] of [...skills].sort(([a], [b]) => a.localeCompare(b))) add(`skill:${k}`, `Known for ${of[0]!.skill}`, of, 3, 3, work);
  return out;
}
