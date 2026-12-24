/** Straight back to the Lobby from any page, however many pages were opened since. */
import { useContext } from 'react';
import { Pressable, Text } from 'react-native';
import { useRouter } from 'expo-router';
import { LobbyIcon } from './icons';
import { useNotifications } from './notification-center';
import { OrgContext } from './org-context';
import { homeOf } from './place';
import { IS_WEB } from './session';
import { currentOrg } from './shell-client';
import { CONTROL, useTheme } from './theme';

export function LobbyButton() {
  const t = useTheme();
  const router = useRouter();
  const session = useContext(OrgContext)?.session ?? null;
  // With no organization joined there is no Lobby to go to (setting up, restoring, linking).
  const joined = useNotifications().length > 0;
  if (!joined && !session) return null;
  const go = () => {
    // From inside an organization it is that organization's Lobby.
    if (!IS_WEB && session) currentOrg.set(session.instance);
    router.dismissTo((IS_WEB ? '/spaces' : homeOf(currentOrg.get())) as never);
  };
  const personal = !IS_WEB && !session && homeOf(currentOrg.get()) === '/personal';
  return (
    <Pressable onPress={go} accessibilityRole="button" accessibilityLabel={personal ? 'My Personal Space' : 'Lobby'}
      style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 6, height: CONTROL, paddingHorizontal: 10, opacity: pressed ? 0.6 : 1 })}>
      <LobbyIcon color={t.accent} size={20} />
      <Text style={{ color: t.accent, fontSize: 16, fontWeight: '600' }}>{personal ? 'Personal' : 'Lobby'}</Text>
    </Pressable>
  );
}
