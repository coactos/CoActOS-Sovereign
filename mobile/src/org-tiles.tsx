/** The Lobby's way into everything an organization does at its own level. */
import { type ReactNode } from 'react';
import { Pressable, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import type { Me } from '@coactos/client-core';
import { orgFunctions, type OrgFunctionGroup, type OrgFunctionKey } from './org-functions';
import { IS_WEB, orgParam } from './session';
import { SectionTitle, useTheme } from './ui';
import {
  AgreementsIcon, BellIcon, ChatIcon, DecisionsIcon, FinancesIcon, InfoIcon, LinkIcon, LockIcon, MeetingsIcon,
  MembersIcon, MetricsIcon, PlusIcon, ProfileIcon, PurposeIcon, RolesIcon, RulesIcon, SkillsIcon, SparkIcon, TensionsIcon, VotesIcon,
} from './icons';

const ICONS: Record<OrgFunctionKey, (props: { color: string; size?: number }) => ReactNode> = {
  members: MembersIcon, profile: ProfileIcon, skills: SkillsIcon, chats: ChatIcon, meetings: MeetingsIcon,
  notifications: BellIcon, membership: InfoIcon, devices: LinkIcon,
  purpose: PurposeIcon, roles: RolesIcon, decisions: DecisionsIcon, votes: VotesIcon, tensions: TensionsIcon,
  agreements: AgreementsIcon, rules: RulesIcon, metrics: MetricsIcon, finances: FinancesIcon,
  applications: PlusIcon, landing: InfoIcon, ai: SparkIcon, audit: LockIcon,
};

export function OrgTiles({ me, instance, groups }: { me: Me; instance: string; groups: OrgFunctionGroup[] }) {
  const t = useTheme();
  const router = useRouter();
  const base = `/org/${orgParam(instance)}`;
  return (
    <>
      {orgFunctions(me).filter((g) => groups.includes(g.group)).map(({ group, items }) => (
        <View key={group} style={{ marginTop: 8 }}>
          <SectionTitle>{group === 'Organization' ? me.org.name : group}</SectionTitle>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
            {items.map(({ key, label: name, path }) => {
              const Icon = ICONS[key];
              const label = key === 'devices' && IS_WEB ? 'This browser' : name;
              return (
                <Pressable
                  key={key}
                  accessibilityRole="button"
                  accessibilityLabel={label}
                  onPress={() => router.push((path ? `${base}/${path}` : base) as never)}
                  style={({ pressed }) => ({ width: '31%', minWidth: 96, maxWidth: 116, alignItems: 'center', paddingVertical: 14, paddingHorizontal: 6, borderWidth: 1, borderColor: t.border, borderRadius: 12, backgroundColor: t.card, opacity: pressed ? 0.7 : 1 })}
                >
                  <Icon color={t.accent} size={22} />
                  <Text style={{ color: t.fg, fontSize: 13, fontWeight: '600', marginTop: 8, textAlign: 'center' }}>{label}</Text>
                </Pressable>
              );
            })}
          </View>
        </View>
      ))}
    </>
  );
}
