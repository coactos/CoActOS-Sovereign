/**
 * The three top-level functions (D-11): **Profile · Connections · Lobby**.
 *
 * Everything else lives *inside* a Space, so these are the only top-level
 * destinations. Rendered at the top of each of the three screens.
 */
import { Pressable, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useTheme } from './ui';

export type TopTab = 'profile' | 'connections' | 'lobby';

const TABS: Array<[TopTab, string, string]> = [
  ['profile', 'Profile', '/profile'],
  ['connections', 'Connections', '/connections'],
  ['lobby', 'Lobby', '/spaces'],
];

export function TopTabs({ active }: { active: TopTab }) {
  const t = useTheme();
  const router = useRouter();
  return (
    <View style={{ flexDirection: 'row', borderWidth: 1, borderColor: t.border, borderRadius: 8, overflow: 'hidden', marginBottom: 12 }}>
      {TABS.map(([key, label, href], i) => {
        const on = key === active;
        return (
          <Pressable
            key={key}
            onPress={() => { if (!on) router.replace(href as never); }}
            accessibilityRole="tab"
            accessibilityState={{ selected: on }}
            style={{ flex: 1, paddingVertical: 10, alignItems: 'center', borderLeftWidth: i ? 1 : 0, borderColor: t.border, backgroundColor: on ? t.accent : 'transparent' }}
          >
            <Text style={{ color: on ? t.onAccent : t.fg, fontWeight: on ? '700' : '400' }}>{label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}
