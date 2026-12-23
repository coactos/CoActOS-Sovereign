/**
 * SQL: tension alias `t` is visible to the member in parameter `me`. The person
 * who raised it and the person it is about always see it; group-visible ones are
 * seen by the group's members (everyone, at organization level). Organization
 * admins get no exception.
 */
export function visibleTensionSql(t: string, me: string): string {
  return `(${t}.raised_by = ${me} OR ${t}.about = ${me} OR (${t}.visibility = 'group' AND (${t}.circle_id IS NULL
            OR EXISTS (SELECT 1 FROM app.circle_members cm WHERE cm.circle_id = ${t}.circle_id AND cm.identity_uuid = ${me}))))`;
}
