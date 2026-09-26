/** Notifications: what needs your attention or happened around you in this organization. */
import { Pressable, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useOrg } from '../../../org-context';
import { useLoad } from '../../../use-load';
import { orgParam } from '../../../session';
import { Body, Button, ErrorText, Screen, useTheme } from '../../../ui';

export default function Notifications() {
  const t = useTheme();
  const router = useRouter();
  const { unreadNotifications, setUnreadNotifications } = useOrg();
  // Reload whenever a new one arrives while this screen is open.
  const { data, error, act, session } = useLoad((s, tok) => s.api.notifications(tok), [unreadNotifications]);
  const base = session ? `/org/${orgParam(session.instance)}` : '';
  const list = data?.notifications ?? [];

  const open = (n: (typeof list)[number]) => void act(async (s, tok) => {
    if (!n.read) setUnreadNotifications((await s.api.markNotificationsRead(tok, { ids: [n.id] })).unread);
    if (n.link) router.push(`${base}/${n.link}` as never);
  });

  return (
    <Screen title="Notifications" onBack={() => router.back()}>
      <ErrorText error={error} />
      {list.some((n) => !n.read) ? (
        <Button label="Mark all as read" kind="link"
          onPress={() => void act(async (s, tok) => setUnreadNotifications((await s.api.markNotificationsRead(tok, { all: true })).unread))} />
      ) : null}
      {data && !list.length ? <Body muted>Nothing yet. You will hear here about roles, agreements, decisions, votes and more.</Body> : null}
      {list.map((n) => (
        <Pressable key={n.id} accessibilityRole="button" onPress={() => open(n)}
          style={{ paddingVertical: 10, borderBottomWidth: 0.5, borderColor: t.border, flexDirection: 'row' }}>
          <View style={{ width: 14, paddingTop: 6 }}>
            {!n.read ? <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: t.accent }} /> : null}
          </View>
          <View style={{ flex: 1 }}>
            <Text style={{ color: t.fg, fontSize: 15, fontWeight: n.read ? '400' : '600' }}>{n.title}</Text>
            {n.body ? <Text style={{ color: t.muted, fontSize: 13 }}>{n.body}</Text> : null}
            <Text style={{ color: t.muted, fontSize: 12, marginTop: 2 }}>{new Date(n.createdAt).toLocaleString()}</Text>
          </View>
        </Pressable>
      ))}
    </Screen>
  );
}
