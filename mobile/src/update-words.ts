/** How an update of an organization's server is told, step by step. */
import type { ServerUpdate, ServerUpdateStep } from '@coactos/client-core';

type Job = NonNullable<ServerUpdate['job']>;
export interface Step { label: string; state: 'done' | 'now' | 'later' }

const STEPS: Array<[ServerUpdateStep, string]> = [
  ['fetch', 'Get the new version'], ['copy', 'Make a copy of everything'], ['start', 'Start the new version'],
];

export function updateSteps(job: Job): Step[] {
  if (job.step === 'back') return [{ label: 'The new version did not start', state: 'done' }, { label: `Put version ${job.from} back with all its data`, state: 'now' }];
  const at = STEPS.findIndex(([s]) => s === job.step); // -1 while it waits for another update
  return STEPS.map(([, label], i) => ({ label, state: job.state === 'done' || i < at ? 'done' : i === at ? 'now' : 'later' }));
}

/** `America/Los_Angeles` as people say it. */
export const placeOf = (zone: string) => (zone.split('/').at(-1) ?? zone).replaceAll('_', ' ');

/**
 * While the server is away it can't say how its update goes. It goes away for the copy, so that is
 * the least that must be happening.
 */
export function whileAway(last: ServerUpdate): ServerUpdate {
  return last.job && (last.job.step === 'waiting' || last.job.step === 'fetch') ? { ...last, job: { ...last.job, step: 'copy' } } : last;
}
export const isAway = (e: unknown) => { const s = (e as { status?: number }).status; return s === undefined || s === 0 || s >= 500; };
