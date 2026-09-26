/** Conversations: one per group you are in, plus direct messages and small groups. */
import { Pressable, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useLoad } from '../../../use-load';
import { orgParam } from '../../../session';
import { Badge, Body, Button, ErrorText, Screen, useTheme } from '../../../ui';

export default function Chats() {
  const t = useTheme();
  const router = useRouter();
  const { data, error, session } = useLoad((s, tok) => s.api.conversations(tok), []);
  const base = session ? `/org/${orgParam(session.instance)}` : '';
  const list = data?.conversations ?? [];
  return (
    <Screen title="Chat" onBack={() => router.back()}>
      <Body muted style={{ fontSize: 13 }}>
        Messages are end-to-end encrypted on your devices. The organization’s server sees who talks with whom and when, never what is said.
      </Body>
      <ErrorText error={error} />
      <Button label="New conversation" onPress={() => router.push(`${base}/new-chat` as never)} />
      {data && !list.length ? <Body muted style={{ marginTop: 12 }}>No conversations yet. Every team or project you are in has one.</Body> : null}
      {list.map((c) => (
        <Pressable key={c.id} accessibilityRole="button" onPress={() => router.push(`${base}/chat/${c.id}` as never)}
          style={{ paddingVertical: 12, borderBottomWidth: 0.5, borderColor: t.border, flexDirection: 'row', alignItems: 'center' }}>
          <View style={{ flex: 1 }}>
            <Text style={{ color: t.fg, fontSize: 16, fontWeight: c.unread ? '700' : '500' }}>{c.title || 'Conversation'}</Text>
            <Text style={{ color: t.muted, fontSize: 13 }}>
              {c.kind === 'group' ? 'Group chat' : c.kind === 'direct' ? 'Direct message' : 'Small group'}
              {c.lastMessageAt ? ` · ${new Date(c.lastMessageAt).toLocaleString()}` : ''}
            </Text>
          </View>
          {c.unread ? <Badge label={String(c.unread)} tone="accent" /> : null}
        </Pressable>
      ))}
    </Screen>
  );
}
