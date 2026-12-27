/** A person's organization card: who they are here, with the profile and skills they chose to show. */
import { Pressable, Text, View } from 'react-native';
import { isPayDetail, SKILL_LEVEL_LABELS, type MemberSummary } from '@coactos/client-core';
import { AGENT_STATE } from './agent-words';
import { Avatar } from './avatar';
import { HEADING, useTheme } from './theme';
import { Badge } from './ui';

type CardMember = Pick<MemberSummary, 'did' | 'displayName' | 'isOrgAdmin' | 'joinedAt' | 'icon' | 'profile' | 'skills' | 'agent'>;

/** `onPress` makes it a card in a list; without it, it is the card itself, with everything on it. */
export function MemberCard({ member: m, orgName, you, onPress }: { member: CardMember; orgName: string; you?: boolean; onPress?: () => void }) {
  const t = useTheme();
  const full = !onPress;
  const since = new Date(m.joinedAt).toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
  const skills = m.skills ?? [];
  const details = (m.profile?.details ?? []).filter((d) => !isPayDetail(d)); // those have a Pay button
  const body = (
    <>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 14 }}>
        <Avatar did={m.did} name={m.displayName} icon={m.icon} size={full ? 72 : 52} still />
        <View style={{ flex: 1 }}>
          <Text style={{ color: t.fg, fontFamily: HEADING, fontSize: full ? 24 : 18, lineHeight: full ? 30 : 24, fontWeight: '700' }}>{m.displayName}{you ? ' (you)' : ''}</Text>
          <Text style={{ color: t.muted, fontSize: 15, lineHeight: 21 }}>{m.agent ? 'AI agent' : m.isOrgAdmin ? 'Admin' : 'Member'}{full ? `, ${orgName}` : ''} since {since}</Text>
        </View>
      </View>
      {m.agent ? (
        <View style={{ marginTop: 12 }}>
          {m.agent.about ? <Text style={{ color: t.fg, fontSize: 16, lineHeight: 22, marginBottom: 6 }}>{m.agent.about}</Text> : null}
          <Text style={{ color: t.muted, fontSize: 15, lineHeight: 22 }}>{m.agent.sponsor ? `${m.agent.sponsor.displayName} answers for it${m.agent.outside ? ' and runs it outside the organization' : ''}` : 'Nobody answers for it now'}</Text>
          {m.agent.state === 'active' ? null : <View style={{ flexDirection: 'row', marginTop: 6 }}><Badge {...AGENT_STATE[m.agent.state]} /></View>}
        </View>
      ) : m.profile ? (
        <View style={{ marginTop: 12 }}>
          <Text style={{ color: t.fg, fontSize: 16, lineHeight: 22 }}><Text style={{ fontWeight: '600' }}>{m.profile.label}</Text>{m.profile.purpose ? `: ${m.profile.purpose}` : ''}</Text>
          {details.map((d) => (
            <Text key={d.key} selectable={full} style={{ color: t.muted, fontSize: 15, lineHeight: 22 }}>{d.key}: <Text style={{ color: t.fg }}>{d.value}</Text></Text>
          ))}
        </View>
      ) : full ? <Text style={{ color: t.muted, fontSize: 15, marginTop: 12 }}>No profile chosen for {orgName} yet.</Text> : null}
      {skills.length ? (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', marginTop: 10 }}>
          {skills.slice(0, full ? undefined : 4).map((s) => <Badge key={s.uuid} label={full ? `${s.name}, ${SKILL_LEVEL_LABELS[s.mastery].toLowerCase()}` : s.name} tone="accent" />)}
          {!full && skills.length > 4 ? <Badge label={`+${skills.length - 4}`} /> : null}
        </View>
      ) : null}
    </>
  );
  if (onPress) {
    return (
      <Pressable accessibilityRole="button" onPress={onPress}
        style={({ pressed }) => ({ backgroundColor: pressed ? t.tint : t.card, borderRadius: 18, borderWidth: 1, borderColor: t.border, padding: 16, marginBottom: 12 })}>
        {body}
      </Pressable>
    );
  }
  // The green edge of the card on the landing page.
  return (
    <View style={{ marginRight: 8, marginBottom: 24 }}>
      <View style={{ position: 'absolute', top: 8, left: 8, right: -8, bottom: -8, borderRadius: 20, backgroundColor: '#b9e8a2' }} />
      <View style={{ backgroundColor: t.card, borderRadius: 20, borderWidth: 1, borderColor: t.border, padding: 20 }}>{body}</View>
    </View>
  );
}
