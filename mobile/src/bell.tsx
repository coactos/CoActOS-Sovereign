/** The notification bell in the corner of every page, with a red dot while something is unread. */
import { useCallback, useSyncExternalStore } from 'react';
import { Pressable, View } from 'react-native';
import { useFocusEffect, useNavigationContainerRef, usePathname, useRouter } from 'expo-router';
import { appLock } from './app-lock';
import { inDeviceShell } from './device-bridge';
import { BellIcon } from './icons';
import { useNotifications, watchNotifications } from './notification-center';
import { checkPhone, usePhoneNotice } from './phone-notices';
import { isOpen } from './route-stack';
import { CONTROL, useTheme } from './theme';

export function Bell() {
  const t = useTheme();
  const router = useRouter();
  const here = usePathname() === '/notifications';
  const navigation = useNavigationContainerRef();
  const orgs = useNotifications();
  const phone = usePhoneNotice();
  const unlocked = useSyncExternalStore(appLock.subscribe, appLock.isUnlocked, appLock.isUnlocked);
  // Back to the list that is already open, so that going back and forth does not pile up pages behind Back.
  const open = () => (isOpen(navigation.getRootState(), 'notifications') ? router.dismissTo('/notifications' as never) : router.push('/notifications' as never));
  useFocusEffect(useCallback(() => { void watchNotifications(); void checkPhone(); }, []));
  // Most notifications come from organizations: with none joined there is usually nothing to show.
  if ((!orgs.length && !phone) || (inDeviceShell() && !unlocked)) return null;
  const unread = orgs.reduce((n, o) => n + o.unread + o.messages, phone ? 1 : 0);
  return (
    <Pressable
      onPress={() => { if (!here) open(); }}
      accessibilityRole="button"
      accessibilityLabel={unread ? `Notifications, ${unread} unread` : 'Notifications'}
      aria-selected={here}
      style={({ pressed }) => ({ width: CONTROL, height: CONTROL, borderRadius: CONTROL / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: here ? t.tint : 'transparent', opacity: pressed ? 0.6 : 1 })}
    >
      <BellIcon color={here ? t.accent : t.fg} size={24} />
      {unread ? <View style={{ position: 'absolute', top: 8, right: 9, width: 12, height: 12, borderRadius: 6, backgroundColor: t.dot, borderWidth: 2, borderColor: t.card }} /> : null}
    </Pressable>
  );
}
