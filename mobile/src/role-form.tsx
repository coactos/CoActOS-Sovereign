/** The fields that define a role: what it is for, what it needs, and what it holds back. */
import { useState } from 'react';
import { Text, View } from 'react-native';
import {
  FINANCE_PERIODS, ROLE_ACTIONS, SKILL_LEVELS, SKILL_LEVEL_LABELS, skillKey,
  type FinancePeriod, type NewRole, type RequiredSkill, type RoleAction, type RoleSummary, type SkillLevel,
} from '@coactos/client-core';
import { PERIOD_LABEL, toMinor } from './role-words';
import { Body, Button, Checkbox, Field, SectionTitle, Segmented, useTheme } from './ui';

const lines = (s: string) => s.split('\n').map((x) => x.trim()).filter(Boolean);

export interface RoleDraft {
  name: string; purpose: string; responsibilities: string; accountabilities: string; decisionRights: string;
  skills: RequiredSkill[]; spendingAuthority: boolean; cap: string; currency: string; period: FinancePeriod; approvals: RoleAction[];
}

export const draftOf = (r?: RoleSummary): RoleDraft => ({
  name: r?.name ?? '', purpose: r?.purpose ?? '', responsibilities: (r?.responsibilities ?? []).join('\n'), accountabilities: (r?.accountabilities ?? []).join('\n'),
  decisionRights: r?.decisionRights ?? '', skills: r?.requiredSkills ?? [], spendingAuthority: r?.spendingAuthority ?? false,
  cap: r?.spendingCapMinor == null ? '' : (r.spendingCapMinor / 100).toFixed(2), currency: r?.spendingCapCurrency ?? 'USD', period: r?.spendingCapPeriod ?? 'monthly', approvals: r?.approvals ?? [],
});

/** Why the draft cannot be saved yet, or null. */
export function draftProblem(d: RoleDraft): string | null {
  if (!d.name.trim()) return 'Give the role a name.';
  if (d.spendingAuthority && toMinor(d.cap) === null) return 'Enter the spending limit as an amount, such as 250.';
  return null;
}

export const roleBody = (d: RoleDraft): Omit<NewRole, 'circleId'> => ({
  name: d.name, purpose: d.purpose, responsibilities: lines(d.responsibilities), accountabilities: lines(d.accountabilities), decisionRights: d.decisionRights,
  requiredSkills: d.skills, approvals: d.approvals,
  spendingAuthority: d.spendingAuthority, spendingCapMinor: d.spendingAuthority ? toMinor(d.cap) : null, spendingCapPeriod: d.period,
});

export function RoleFields({ draft, onChange, autoFocus }: { draft: RoleDraft; onChange: (patch: Partial<RoleDraft>) => void; autoFocus?: boolean }) {
  const t = useTheme();
  const [skill, setSkill] = useState('');
  const [level, setLevel] = useState<SkillLevel | 'any'>('any');
  const known = draft.skills.some((s) => skillKey(s.name) === skillKey(skill));
  const addSkill = () => {
    onChange({ skills: [...draft.skills, { name: skill.trim(), level: level === 'any' ? null : level }] });
    setSkill('');
    setLevel('any');
  };
  return (
    <>
      <Field label="Role name" value={draft.name} onChangeText={(name) => onChange({ name })} maxLength={120} autoFocus={autoFocus} />
      <Field label="Purpose" value={draft.purpose} onChangeText={(purpose) => onChange({ purpose })} multiline />
      <Field label="Responsibilities (one per line)" value={draft.responsibilities} onChangeText={(responsibilities) => onChange({ responsibilities })} multiline />
      <Field label="Accountabilities (one per line)" value={draft.accountabilities} onChangeText={(accountabilities) => onChange({ accountabilities })} multiline />
      <Field label="Decision rights" value={draft.decisionRights} onChangeText={(decisionRights) => onChange({ decisionRights })} multiline />

      <SectionTitle>Skills it needs</SectionTitle>
      {draft.skills.map((s) => (
        <View key={s.name} style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
          <Text style={{ color: t.fg, fontSize: 16, flex: 1 }}>{s.name}{s.level ? ` · ${SKILL_LEVEL_LABELS[s.level]} or above` : ''}</Text>
          <Button label="Remove" kind="link" onPress={() => onChange({ skills: draft.skills.filter((x) => x !== s) })} />
        </View>
      ))}
      <Field label="Add a skill (optional)" value={skill} onChangeText={setSkill} maxLength={120} placeholder="Food safety" />
      {skill.trim() ? (
        <>
          <Segmented label="Level needed" value={level} onChange={setLevel}
            options={[['any', 'Any'], ...SKILL_LEVELS.map((l) => [l, SKILL_LEVEL_LABELS[l]] as [SkillLevel, string])]} />
          <Button label={known ? 'Already listed' : 'Add this skill'} kind="secondary" onPress={addSkill} disabled={known} />
        </>
      ) : null}

      <SectionTitle>Limits</SectionTitle>
      <Checkbox label="This role has spending authority" checked={draft.spendingAuthority} onChange={(spendingAuthority) => onChange({ spendingAuthority })} />
      {draft.spendingAuthority ? (
        <>
          <Field label={`Spending limit (${draft.currency})`} value={draft.cap} onChangeText={(cap) => onChange({ cap })} keyboardType="decimal-pad" />
          <Segmented label="Per" value={draft.period} onChange={(period) => onChange({ period })} options={FINANCE_PERIODS.map((p) => [p, PERIOD_LABEL[p]] as [FinancePeriod, string])} />
          <Body muted>An expense above the limit is not recorded until someone who defines roles here approves it.</Body>
        </>
      ) : null}
      <Body style={{ marginTop: 8, marginBottom: 4 }}>Always ask for approval before:</Body>
      {ROLE_ACTIONS.filter((a) => a.action !== 'expense' || draft.spendingAuthority || draft.approvals.includes('expense')).map((a) => (
        <View key={a.action}>
          <Checkbox label={a.label} checked={draft.approvals.includes(a.action)}
            onChange={(on) => onChange({ approvals: on ? [...draft.approvals, a.action] : draft.approvals.filter((x) => x !== a.action) })} />
          <Body muted style={{ fontSize: 14, marginBottom: 6 }}>{a.description}</Body>
        </View>
      ))}
    </>
  );
}
