/** When an agent wakes by the clock: "daily 09:00", "weekdays 09:00" or "mon,thu 14:30", in a time zone. */
import { WEEKDAYS, expandOccurrences, isTimeZone, wallTime, zonedInstant, type Weekday } from '@coactos/client-core/meetings';

const DAY = 86_400_000;
const NAMES: Record<string, Weekday> = { mon: 'MO', tue: 'TU', wed: 'WE', thu: 'TH', fri: 'FR', sat: 'SA', sun: 'SU' };

function parse(text: string): { days: Weekday[]; h: number; mi: number; zone: string } {
  const [when, time, zone, ...more] = text.trim().split(/\s+/);
  const clock = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(time ?? '');
  const days = when?.toLowerCase() === 'daily' ? [...WEEKDAYS] : when?.toLowerCase() === 'weekdays' ? WEEKDAYS.slice(0, 5) : (when ?? '').toLowerCase().split(',').map((d) => NAMES[d]);
  if (!clock || more.length || days.some((d) => !d)) throw new Error('A schedule looks like "daily 09:00", "weekdays 09:00" or "mon,thu 14:30".');
  if (!isTimeZone(zone)) throw new Error(`${zone ?? 'That'} is not a time zone. Use a name such as America/New_York.`);
  return { days, h: Number(clock[1]), mi: Number(clock[2]), zone };
}

/** With its time zone, checked. */
export function readSchedule(text: string, zone: string): string {
  const full = text.trim().split(/\s+/).length === 2 ? `${text.trim()} ${zone}` : text.trim();
  parse(full);
  return full;
}

/** The first time after `now`. It stays at the same hour when the clocks change. */
export function nextTime(schedule: string, now: Date): Date {
  const s = parse(schedule);
  const day = wallTime(new Date(now.getTime() - 8 * DAY), s.zone);
  const startsAt = zonedInstant({ ...day, h: s.h, mi: s.mi, s: 0 }, s.zone);
  const next = expandOccurrences({ startsAt, durationMinutes: null, timezone: s.zone, recurrence: { freq: 'weekly', byDay: s.days } }, new Date(now.getTime() + 1), new Date(now.getTime() + 9 * DAY), 1)[0];
  return next.startsAt;
}
