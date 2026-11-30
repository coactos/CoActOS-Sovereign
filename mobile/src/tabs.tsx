/**
 * The three top-level functions (D-11), as an icon bar: **Lobby · Connections · Profile**.
 *
 * The bar is pinned to the top of each of the three screens, and the active tab's header is
 * drawn *underneath* the bar — the per-screen big titles used to sit above it.
 */
import type { ReactNode } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useTheme } from './ui';
import { ConnectionsIcon, LobbyIcon, ProfileIcon } from './icons';

export type TopTab = 'lobby' | 'connections' | 'profile';

type Icon = (props: { color: string; size?: number }) => ReactNode;

const TABS: Array<{ key: TopTab; label: string; href: string; Icon: Icon }> = [
  { key: 'lobby', label: 'Lobby', href: '/spaces', Icon: LobbyIcon },
  { key: 'connections', label: 'Connections', href: '/connections', Icon: ConnectionsIcon },
  { key: 'profile', label: 'Profile', href: '/profile', Icon: ProfileIcon },
];

/** The icon bar. Icons only; the name is carried by the screen-reader label. */
export function TopTabs({ active }: { active: TopTab }) {
  const t = useTheme();
  const router = useRouter();
  return (
    <View style={{ flexDirection: 'row', backgroundColor: t.bg, borderBottomWidth: 1, borderBottomColor: t.border }}>
      {TABS.map(({ key, label, href, Icon }) => {
        const on = key === active;
        return (
          <Pressable
            key={key}
            onPress={() => { if (!on) router.replace(href as never); }}
            accessibilityRole="tab"
            accessibilityLabel={label}
            accessibilityState={{ selected: on }}
            style={({ pressed }) => ({
              flex: 1,
              alignItems: 'center',
              paddingVertical: 12,
              opacity: pressed ? 0.6 : 1,
              borderBottomWidth: 2,
              borderBottomColor: on ? t.accent : 'transparent',
            })}
          >
            <Icon color={on ? t.accent : t.muted} size={24} />
          </Pressable>
        );
      })}
    </View>
  );
}

/** A top-level screen: the icon bar at the very top, its header directly beneath it, then content. */
export function TabScreen({ active, title, children }: { active: TopTab; title: string; children: ReactNode }) {
  const t = useTheme();
  return (
    <View style={{ flex: 1, backgroundColor: t.bg }}>
      <View style={{ paddingTop: 64, backgroundColor: t.bg }}>
        <TopTabs active={active} />
      </View>
      <ScrollView
        contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 16, paddingBottom: 48 }}
        keyboardShouldPersistTaps="handled"
      >
        <Text accessibilityRole="header" style={{ fontSize: 26, fontWeight: '700', color: t.fg, marginBottom: 12 }}>{title}</Text>
        {children}
      </ScrollView>
    </View>
  );
}
