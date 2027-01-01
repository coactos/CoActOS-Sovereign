/** The Spaces, teams and projects someone could share in, in the order they sit inside each other. */
import type { CircleSummary } from '@coactos/client-core';

export interface SharePlace { id: string; name: string; /** What it is inside of, outermost first. */ inside: string[]; kind: CircleSummary['kind']; members: number; depth: number }

/** Only those the person is in. One inside a Space they are not in still shows, under that Space's name. */
export function sharePlaces(circles: readonly CircleSummary[]): SharePlace[] {
  const byId = new Map(circles.map((c) => [c.id, c]));
  const inside = (c: CircleSummary): string[] => {
    const names: string[] = [];
    const seen = new Set([c.id]);
    for (let p = c.parentId ? byId.get(c.parentId) : undefined; p && !seen.has(p.id); p = p.parentId ? byId.get(p.parentId) : undefined) { names.unshift(p.name); seen.add(p.id); }
    return names;
  };
  return circles.filter((c) => c.youAreMember && !c.archived)
    .map((c) => { const path = inside(c); return { id: c.id, name: c.name, inside: path, kind: c.kind, members: c.memberCount, depth: path.length }; })
    .sort((a, b) => [...a.inside, a.name].join('\u0000').localeCompare([...b.inside, b.name].join('\u0000')));
}
