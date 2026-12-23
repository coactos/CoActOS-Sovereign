/** Where roles belong, in words, for the Roles screens. */
import type { CircleSummary, RoleSummary } from '@coactos/client-core';

type Circle = Pick<CircleSummary, 'id' | 'name' | 'kind' | 'parentId'>;

/** What to call a circle: at the top level it is a Space, inside one a team or project. */
export const circleNoun = (c: Pick<Circle, 'kind' | 'parentId'>): string => (c.parentId === null ? 'Space' : c.kind === 'team' ? 'team' : 'project');

/** "Kitchen · Space", or "Pastry · project in Kitchen" when the circle around it is known. */
export function circleLabel(c: Circle, circles: readonly Circle[]): string {
  const parent = circles.find((p) => p.id === c.parentId);
  return `${c.name} · ${circleNoun(c)}${parent ? ` in ${parent.name}` : ''}`;
}

/** Roles under the circle each belongs to, organization-wide ones first. Two circles may share a name, so this goes by id. */
export function groupRoles<R extends Pick<RoleSummary, 'circleId' | 'circleName'>>(
  roles: readonly R[], circles: readonly Circle[],
): Array<{ id: string | null; label: string; roles: R[] }> {
  const out = new Map<string | null, { id: string | null; label: string; roles: R[] }>();
  for (const r of roles) {
    const id = r.circleId ?? null;
    const circle = circles.find((c) => c.id === id);
    const label = id === null ? 'Organization-wide' : circle ? circleLabel(circle, circles) : r.circleName ?? 'Another group';
    if (!out.has(id)) out.set(id, { id, label, roles: [] });
    out.get(id)!.roles.push(r);
  }
  return [...out.values()].sort((a, b) => Number(a.id !== null) - Number(b.id !== null) || a.label.localeCompare(b.label));
}
