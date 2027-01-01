/** What Connections says about how two people know each other. */
import type { Relationship } from './connections';

export const howMet = (p: Pick<Relationship, 'method'>): string =>
  p.method === 'in_person' ? 'Met in person' : p.method === 'relayed' ? 'Confirmed through an organization' : 'Connected';
export const people = (n: number): string => (n === 1 ? '1 person' : `${n} people`);
