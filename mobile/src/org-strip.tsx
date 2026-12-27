/** Which organization this page belongs to, under the bar at the top. Tapping it opens what there is to know about it. */
import { useContext } from 'react';
import { Pressable, Text, View, type ViewStyle } from 'react-native';
import { usePathname, useRouter } from 'expo-router';
import { OrgContext } from './org-context';
import { orgParam } from './session';
import { HEADING, useTheme } from './theme';

export function OrgStrip({ name, style }: { name?: string | null; style: ViewStyle }) {
  const t = useTheme();
  const router = useRouter();
  const path = usePathname();
  const org = useContext(OrgContext);
  const shown = org ? org.name : name;
  if (!org && !shown) return null;
  const canOpen = org?.session && org.me && !path.endsWith('/info');
  return (
    <View style={{ backgroundColor: t.tint }}>
      <Pressable disabled={!canOpen} onPress={() => router.push(`/org/${orgParam(org!.session!.instance)}/info` as never)}
        accessibilityRole={canOpen ? 'button' : undefined} accessibilityLabel={canOpen ? `${shown}. About this organization` : undefined}
        style={({ pressed }) => [style, { minHeight: 34, justifyContent: 'center', opacity: pressed ? 0.6 : 1 }]}>
        <Text numberOfLines={1} style={{ color: t.deep, fontFamily: HEADING, fontSize: 15, lineHeight: 20, fontWeight: '700' }}>{shown ?? ' '}</Text>
      </Pressable>
    </View>
  );
}
