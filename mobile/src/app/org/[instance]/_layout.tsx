/**
 * Organization shell: a stack, exactly like the phone. The web is the same app on
 * a bigger screen — no desktop sidebar, no separate navigation.
 */
import { Redirect, Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { Pressable, Text, View } from 'react-native';
import { OrgProvider, useOrg } from '../../../org-context';
import { IS_WEB, orgFromParam, orgParam } from '../../../session';
import { BellIcon } from '../../../icons';
import { useTheme } from '../../../ui';

export default function OrgLayout() {
  const { instance } = useLocalSearchParams<{ instance: string }>();
  const url = orgFromParam(instance);
  return (
    <OrgProvider instance={url}>
      <Shell />
    </OrgProvider>
  );
}

function Shell() {
  const t = useTheme();
  const { signedOut } = useOrg();
  // A plain browser that is not linked yet goes to the linking screen.
  if (IS_WEB && signedOut) return <Redirect href="/link" />;
  return (
    <View style={{ flex: 1, backgroundColor: t.bg }}>
      <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: t.bg } }} />
      <OrgBell />
    </View>
  );
}

/** Notification bell, top-right of every organization screen (unread count is per-org). */
function OrgBell() {
  const t = useTheme();
  const router = useRouter();
  const { session, unreadNotifications } = useOrg();
  if (!session) return null;
  const base = `/org/${orgParam(session.instance)}`;
  return (
    <Pressable
      onPress={() => router.push(`${base}/notifications` as never)}
      accessibilityRole="button"
      accessibilityLabel="Notifications"
      style={{ position: 'absolute', top: 56, right: 16, zIndex: 100, padding: 9, borderRadius: 22, borderWidth: 1, borderColor: t.border, backgroundColor: t.card }}
    >
      <BellIcon color={t.fg} size={20} />
      {unreadNotifications > 0 ? (
        <View style={{ position: 'absolute', top: -5, right: -5, minWidth: 18, height: 18, borderRadius: 9, backgroundColor: t.accent, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 4 }}>
          <Text style={{ color: t.onAccent, fontSize: 11, fontWeight: '700' }}>{unreadNotifications > 99 ? '99+' : unreadNotifications}</Text>
        </View>
      ) : null}
    </Pressable>
  );
}
