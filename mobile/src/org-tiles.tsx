/** The Lobby's way into everything an organization does at its own level. */
import { Fragment, type ReactNode } from 'react';
import { useRouter } from 'expo-router';
import type { Me } from '@coactos/client-core';
import { orgFunctions, type OrgFunctionGroup, type OrgFunctionKey } from './org-functions';
import { useNotifications } from './notification-center';
import { IS_WEB, orgParam } from './session';
import { SectionTitle, Tiles } from './ui';
import {
  AgreementsIcon, AwardIcon, BoardIcon, ChatIcon, CheckIcon, DecisionsIcon, DocumentIcon, FinancesIcon, FlagIcon, InfoIcon, LinkIcon, LockIcon, MeetingsIcon,
  MembersIcon, MetricsIcon, PaymentsIcon, PlusIcon, ProfileIcon, PurposeIcon, RolesIcon, RulesIcon, SkillsIcon, SparkIcon, TensionsIcon, VotesIcon,
} from './icons';

const ICONS: Record<OrgFunctionKey, (props: { color: string; size?: number }) => ReactNode> = {
  info: InfoIcon, members: MembersIcon, agents: SparkIcon, profile: ProfileIcon, skills: SkillsIcon, recognition: AwardIcon, chats: ChatIcon, meetings: MeetingsIcon,
  membership: CheckIcon, devices: LinkIcon, payments: PaymentsIcon, paymentSettings: PaymentsIcon,
  purpose: PurposeIcon, roles: RolesIcon, decisions: DecisionsIcon, decisionLog: BoardIcon, votes: VotesIcon, tensions: TensionsIcon,
  agreements: AgreementsIcon, rules: RulesIcon, admins: LockIcon, metrics: MetricsIcon, finances: FinancesIcon,
  applications: PlusIcon, landing: DocumentIcon, ai: SparkIcon, audit: LockIcon, safety: FlagIcon,
};

export function OrgTiles({ me, instance, groups }: { me: Me; instance: string; groups: OrgFunctionGroup[] }) {
  const router = useRouter();
  const messages = useNotifications().find((o) => o.org === instance)?.messages;
  const base = `/org/${orgParam(instance)}`;
  return (
    <>
      {orgFunctions(me).filter((g) => groups.includes(g.group)).map(({ group, items }) => (
        <Fragment key={group}>
          <SectionTitle>{group === 'Organization' ? me.org.name : group}</SectionTitle>
          <Tiles items={items.map(({ key, label, path }) => ({
            key, icon: ICONS[key], label: key === 'devices' && IS_WEB ? 'This browser' : label, news: key === 'chats' ? messages : key === 'safety' ? me.safety?.reports || undefined : key === 'recognition' ? me.recognition?.waiting || undefined : undefined,
            onPress: () => router.push((path ? `${base}/${path}` : base) as never),
          }))} />
        </Fragment>
      ))}
    </>
  );
}
