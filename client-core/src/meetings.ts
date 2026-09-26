/**
 * Meetings (plan §7a): kinds, recurrence and time-zone arithmetic, shared by
 * the instance (which expands series into occurrences) and the app.
 *
 * A recurring meeting keeps its local wall-clock time in its time zone
 * ("Tuesdays 19:00 Europe/Oslo" stays at 19:00 across daylight-saving changes).
 */

export type MeetingKind = 'governance' | 'tactical' | 'retrospective' | 'other';
export type Rsvp = 'invited' | 'yes' | 'maybe' | 'no';
export type Weekday = 'MO' | 'TU' | 'WE' | 'TH' | 'FR' | 'SA' | 'SU';
export type AgendaItemKind = 'tension' | 'proposal' | 'review' | 'check_in' | 'other';

export const MEETING_KINDS: Record<MeetingKind, string> = {
  governance: 'Governance', tactical: 'Tactical', retrospective: 'Retrospective', other: 'Meeting',
};
export const AGENDA_KINDS: Record<AgendaItemKind, string> = {
  tension: 'Tension', proposal: 'Proposal', review: 'Review', check_in: 'Check-in', other: 'Other',
};
export const RSVP_WORDS: Record<Rsvp, string> = { invited: 'Not answered', yes: 'Going', maybe: 'Maybe', no: 'Not going' };
export const WEEKDAYS: readonly Weekday[] = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'];

export const isMeetingKind = (v: unknown): v is MeetingKind => typeof v === 'string' && v in MEETING_KINDS;
export const isAgendaKind = (v: unknown): v is AgendaItemKind => typeof v === 'string' && v in AGENDA_KINDS;

export interface Recurrence {
  freq: 'daily' | 'weekly' | 'monthly';
  /** Every N days/weeks/months (default 1). */
  interval?: number;
  /** Weekly: which weekdays (default: the first occurrence's weekday). */
  byDay?: Weekday[];
  /** Stop after this date (inclusive, ISO date or instant) … */
  until?: string;
  /** … or after this many occurrences. */
  count?: number;
}

export function validateRecurrence(r: unknown): Recurrence | null {
  if (r === null || r === undefined) return null;
  if (typeof r !== 'object') throw new Error('recurrence must be an object');
  const x = r as Record<string, unknown>;
  if (x.freq !== 'daily' && x.freq !== 'weekly' && x.freq !== 'monthly') throw new Error('recurrence.freq must be daily, weekly or monthly');
  const out: Recurrence = { freq: x.freq };
  if (x.interval !== undefined) {
    if (!Number.isInteger(x.interval) || (x.interval as number) < 1 || (x.interval as number) > 52) throw new Error('recurrence.interval must be 1–52');
    out.interval = x.interval as number;
  }
  if (x.byDay !== undefined) {
    if (!Array.isArray(x.byDay) || !x.byDay.length || x.byDay.some((d) => !WEEKDAYS.includes(d as Weekday))) throw new Error('recurrence.byDay must list weekdays (MO…SU)');
    out.byDay = [...new Set(x.byDay as Weekday[])];
  }
  if (x.until !== undefined) {
    if (typeof x.until !== 'string' || Number.isNaN(Date.parse(x.until))) throw new Error('recurrence.until must be a date');
    out.until = x.until;
  }
  if (x.count !== undefined) {
    if (!Number.isInteger(x.count) || (x.count as number) < 1 || (x.count as number) > 1000) throw new Error('recurrence.count must be 1–1000');
    out.count = x.count as number;
  }
  return out;
}

// ── time zones (via Intl; no library) ──────────────────────────────────────

interface Wall { y: number; mo: number; d: number; h: number; mi: number; s: number }

const fmtCache = new Map<string, Intl.DateTimeFormat>();
function fmt(tz: string) {
  let f = fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
    fmtCache.set(tz, f);
  }
  return f;
}

export function isTimeZone(tz: unknown): tz is string {
  if (typeof tz !== 'string' || !tz) return false;
  try { fmt(tz); return true; } catch { return false; }
}

/** Wall-clock time of an instant in a zone. */
export function wallTime(instant: Date, tz: string): Wall {
  const parts = Object.fromEntries(fmt(tz).formatToParts(instant).map((p) => [p.type, p.value]));
  return { y: +parts.year, mo: +parts.month, d: +parts.day, h: +parts.hour % 24, mi: +parts.minute, s: +parts.second };
}

/** The instant at which a zone's clock shows this wall time (the earlier one if ambiguous). */
export function zonedInstant(w: Wall, tz: string): Date {
  const asUtc = Date.UTC(w.y, w.mo - 1, w.d, w.h, w.mi, w.s);
  let guess = asUtc;
  for (let i = 0; i < 3; i++) {
    const seen = wallTime(new Date(guess), tz);
    const diff = asUtc - Date.UTC(seen.y, seen.mo - 1, seen.d, seen.h, seen.mi, seen.s);
    if (diff === 0) break;
    guess += diff;
  }
  return new Date(guess);
}

// ── expansion ──────────────────────────────────────────────────────────────

export interface SeriesInput {
  startsAt: Date;
  /** Duration in minutes (null: open-ended / all day handled by the caller). */
  durationMinutes: number | null;
  timezone: string;
  recurrence: Recurrence | null;
}

export interface Occurrence {
  /** The occurrence's original start: its stable key even if it is moved. */
  occurrenceStart: Date;
  startsAt: Date;
  endsAt: Date | null;
}

const DAY_INDEX: Record<Weekday, number> = { SU: 0, MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6 };

/** Occurrences whose start falls in [from, to). Non-recurring meetings have one. */
export function expandOccurrences(s: SeriesInput, from: Date, to: Date, maxResults = 500): Occurrence[] {
  const make = (start: Date): Occurrence => ({
    occurrenceStart: start, startsAt: start, endsAt: s.durationMinutes === null ? null : new Date(start.getTime() + s.durationMinutes * 60_000),
  });
  if (!s.recurrence) return s.startsAt >= from && s.startsAt < to ? [make(s.startsAt)] : [];
  const r = s.recurrence;
  const interval = r.interval ?? 1;
  const until = r.until ? new Date(/^\d{4}-\d{2}-\d{2}$/.test(r.until) ? `${r.until}T23:59:59Z` : r.until) : null;
  const w0 = wallTime(s.startsAt, s.timezone);
  const out: Occurrence[] = [];
  let n = 0; // occurrences counted from the series start (for `count`)
  const push = (wall: Wall): boolean => {
    const start = zonedInstant(wall, s.timezone);
    if (start < s.startsAt) return true;
    if (until && start > until) return false;
    if (r.count !== undefined && n >= r.count) return false;
    n++;
    if (start >= to) return false;
    if (start >= from) out.push(make(start));
    return out.length < maxResults;
  };
  const time = { h: w0.h, mi: w0.mi, s: w0.s };
  if (r.freq === 'daily') {
    for (let i = 0; i < 20_000; i++) {
      const dt = new Date(Date.UTC(w0.y, w0.mo - 1, w0.d + i * interval));
      if (!push({ y: dt.getUTCFullYear(), mo: dt.getUTCMonth() + 1, d: dt.getUTCDate(), ...time })) break;
    }
  } else if (r.freq === 'weekly') {
    const firstDow = new Date(Date.UTC(w0.y, w0.mo - 1, w0.d)).getUTCDay();
    const days = (r.byDay ?? [WEEKDAYS[(firstDow + 6) % 7]]).map((d) => DAY_INDEX[d]).sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7));
    const mondayOffset = (firstDow + 6) % 7; // days since Monday
    outer: for (let wk = 0; wk < 5_000; wk++) {
      for (const dow of days) {
        const delta = wk * 7 * interval - mondayOffset + ((dow + 6) % 7);
        const dt = new Date(Date.UTC(w0.y, w0.mo - 1, w0.d + delta));
        if (!push({ y: dt.getUTCFullYear(), mo: dt.getUTCMonth() + 1, d: dt.getUTCDate(), ...time })) break outer;
      }
    }
  } else {
    for (let i = 0; i < 2_000; i++) {
      const m = w0.mo - 1 + i * interval;
      const y = w0.y + Math.floor(m / 12);
      const mo = (m % 12) + 1;
      const last = new Date(Date.UTC(y, mo, 0)).getUTCDate();
      if (w0.d > last) continue; // e.g. the 31st in a 30-day month: skipped, as in iCalendar
      if (!push({ y, mo, d: w0.d, ...time })) break;
    }
  }
  return out;
}

/** "Every week on Tuesday", "Every 2 months", … */
export function describeRecurrence(r: Recurrence | null): string {
  if (!r) return 'Once';
  const n = r.interval ?? 1;
  const unit = { daily: 'day', weekly: 'week', monthly: 'month' }[r.freq];
  const names: Record<Weekday, string> = { MO: 'Monday', TU: 'Tuesday', WE: 'Wednesday', TH: 'Thursday', FR: 'Friday', SA: 'Saturday', SU: 'Sunday' };
  let s = n === 1 ? `Every ${unit}` : `Every ${n} ${unit}s`;
  if (r.freq === 'weekly' && r.byDay?.length) s += ` on ${r.byDay.map((d) => names[d]).join(', ')}`;
  if (r.until) s += ` until ${r.until.slice(0, 10)}`;
  if (r.count) s += `, ${r.count} times`;
  return s;
}
