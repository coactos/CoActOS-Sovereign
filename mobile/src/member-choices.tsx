/** “What can members do here?”, asked when a Space, team or project is made. What is not touched follows the rules above it. */
import { useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import { MEMBER_CHOICES, choiceRule, inheritedChoice, type GovernanceView, type MemberChoiceValue } from '@coactos/client-core';
import type { OrgSession } from './session';
import { Body, SectionTitle, Segmented, useTheme } from './ui';

export type Picked = Partial<Record<string, MemberChoiceValue>>;

export function MemberChoices({ session, parentId, aboveName, picked, onPick }: {
  session: OrgSession; parentId: string | null; /** Whose rules it follows. */ aboveName: string;
  picked: Picked; onPick: (p: Picked) => void;
}) {
  const t = useTheme();
  const [above, setAbove] = useState<GovernanceView | null>(null);
  useEffect(() => {
    let here = true;
    setAbove(null);
    // Without an answer nothing is asked, and the new one simply follows the rules above it.
    void (async () => { const v = await session.api.governance(await session.token(), parentId); if (here) setAbove(v); })().catch(() => {});
    return () => { here = false; };
  }, [session, parentId]);
  if (!above) return null;
  const asked = MEMBER_CHOICES.flatMap((c) => { const from = inheritedChoice(c, above.rules); return from ? [{ c, from }] : []; });
  if (!asked.length) return null;
  return (
    <>
      <SectionTitle>What can members do here?</SectionTitle>
      <Body muted>{`Members can always open what is here. Set here what else they can do. You can change it later under Rules.`}</Body>
      {asked.map(({ c, from }) => (
        <View key={c.key} style={{ marginBottom: 10 }}>
          <Text style={{ color: t.fg, fontSize: 16, lineHeight: 22, fontWeight: '600' }}>{c.label}</Text>
          {c.description ? <Text style={{ color: t.muted, fontSize: 14, lineHeight: 19 }}>{c.description}</Text> : null}
          <Segmented label={c.label} hideLabel value={picked[c.key] ?? from} onChange={(v) => onPick({ ...picked, [c.key]: v === from ? undefined : v })}
            options={[['members', 'All members'], ['admins', 'Only admins'], ...(from === 'other' ? [['other', `As in ${aboveName}`] as [MemberChoiceValue, string]] : [])]} />
        </View>
      ))}
    </>
  );
}

/** Set what was picked. Returns the labels of what could not be set. */
export async function setMemberChoices(session: OrgSession, groupId: string, picked: Picked): Promise<string[]> {
  const missed: string[] = [];
  for (const c of MEMBER_CHOICES) {
    const value = picked[c.key];
    if (!value || value === 'other') continue;
    try {
      for (const action of c.actions) await session.api.setRule(await session.token(), groupId, action, choiceRule(action, value));
    } catch { missed.push(c.label); }
  }
  return missed;
}
