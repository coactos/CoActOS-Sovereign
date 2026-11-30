/**
 * Organization shell. Phones: a stack. Laptop-width browsers: a sidebar with
 * the organization's sections next to the page.
 */
import { Pressable, ScrollView, Text, View, useWindowDimensions } from 'react-native';
import { Redirect, Slot, Stack, useLocalSearchParams, usePathname, useRouter } from 'expo-router';
import { OrgProvider, useOrg } from '../../../org-context';
import { IS_WEB, browserClient, orgFromParam, orgParam } from '../../../session';
import { inDeviceShell } from '../../../device-bridge';
import { instances } from '../../../shell-client';
import { useTheme } from '../../../ui';

export default function OrgLayout() {
  const { instance } = useLocalSearchParams<{ instance: string }>();
  const url = orgFromParam(instance);
  return (
    <OrgProvider instance={url}>
      <Shell instance={url} />
    </OrgProvider>
  );
}

function Shell({ instance }: { instance: string }) {
  const { width } = useWindowDimensions();
  const t = useTheme();
  const { signedOut } = useOrg();
  if (IS_WEB && signedOut) return <Redirect href="/link" />;
  if (!(IS_WEB && width >= 900)) {
    return <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: t.bg } }} />;
  }
  return (
    <View style={{ flex: 1, flexDirection: 'row', backgroundColor: t.bg }}>
      <Sidebar instance={instance} />
      <View style={{ flex: 1, maxWidth: 880 }}>
        <Slot />
      </View>
    </View>
  );
}

function Sidebar({ instance }: { instance: string }) {
  const t = useTheme();
  const router = useRouter();
  const pathname = usePathname();
  const { me, unreadNotifications } = useOrg();
  const base = `/org/${orgParam(instance)}`;
  const items: Array<[string, string]> = [
    ['Home', base],
    ['Purpose', `${base}/purpose`],
    [unreadNotifications ? `Notifications (${unreadNotifications})` : 'Notifications', `${base}/notifications`],
    ['Chat', `${base}/chats`],
    ['Meetings', `${base}/meetings`],
    ['Decisions', `${base}/decisions`],
    ['Votes', `${base}/votes`],
    ['Tensions', `${base}/tensions`],
    ['Agreements', `${base}/agreements`],
    ['Teams & projects', `${base}/groups`],
    ['Roles', `${base}/roles`],
    ['Members', `${base}/members`],
    ['People you know', `${base}/connect`],
    ['Rules', `${base}/rules`],
    ['Metrics', `${base}/metrics`],
    ...(me?.isOrgAdmin ? [['AI assistant', `${base}/ai-settings`] as [string, string], ['Audit log', `${base}/audit`] as [string, string]] : []),
    ['This browser', `${base}/devices`],
  ];
  const active = (href: string) => (href === base ? pathname === base : pathname.startsWith(href));
  return (
    <ScrollView style={{ width: 240, borderRightWidth: 1, borderColor: t.border, backgroundColor: t.card }} contentContainerStyle={{ paddingTop: 48, paddingHorizontal: 16, paddingBottom: 32 }}>
      <Text style={{ color: t.fg, fontSize: 18, fontWeight: '700', marginBottom: 4 }}>{me?.org.name ?? '…'}</Text>
      <Text style={{ color: t.muted, fontSize: 13, marginBottom: 24 }}>{me ? `${me.displayName}${me.isOrgAdmin ? ' · admin' : ''}` : ''}</Text>
      {items.map(([label, href]) => (
        <Pressable
          key={href}
          onPress={() => router.push(href as never)}
          accessibilityRole="link"
          style={{ paddingVertical: 10, paddingHorizontal: 12, borderRadius: 8, marginBottom: 4, backgroundColor: active(href) ? t.bg : 'transparent' }}
        >
          <Text style={{ color: active(href) ? t.accent : t.fg, fontWeight: active(href) ? '600' : '400' }}>{label}</Text>
        </Pressable>
      ))}
      <Pressable
        onPress={async () => {
          // The shell holds its own identity: leaving just forgets this org here.
          // A plain browser was linked by a phone, so leaving revokes that link.
          if (inDeviceShell()) { instances.remove(instance); router.replace('/shell'); return; }
          await (await browserClient()).unlink(); router.replace('/link');
        }}
        accessibilityRole="button"
        style={{ marginTop: 24, paddingVertical: 10, paddingHorizontal: 12 }}
      >
        <Text style={{ color: t.muted }}>{inDeviceShell() ? 'Sign out of this organization' : 'Sign out this browser'}</Text>
      </Pressable>
    </ScrollView>
  );
}
