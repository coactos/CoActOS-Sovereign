/** Conversations: one per group you are in, plus direct messages and small groups. */
import { useRouter } from 'expo-router';
import { useLoad } from '../../../use-load';
import { orgParam } from '../../../session';
import { ChatIcon } from '../../../icons';
import { ago, Badge, Body, Button, EmptyState, ErrorText, Row, Screen, useTheme } from '../../../ui';

export default function Chats() {
  const t = useTheme();
  const router = useRouter();
  const { data, error, session } = useLoad((s, tok) => s.api.conversations(tok), []);
  const base = session ? `/org/${orgParam(session.instance)}` : '';
  const list = data?.conversations ?? [];
  return (
    <Screen title="Chat" onBack={() => router.back()}>
      <ErrorText error={error} />
      <Button label="New conversation" onPress={() => router.push(`${base}/new-chat` as never)} />
      {data && !list.length ? <EmptyState title="No conversations yet" hint="Every Space, team and project you’re in has a chat." /> : null}
      {list.map((c) => (
        <Row key={c.id} icon={<ChatIcon color={t.accent} size={20} />} title={c.title || 'Conversation'} strong={c.unread > 0}
          subtitle={`${c.kind === 'group' ? 'Group chat' : c.kind === 'direct' ? 'Direct message' : 'Small group'}${c.lastMessageAt ? ` · ${ago(c.lastMessageAt)}` : ''}`}
          trailing={c.unread ? <Badge label={`${c.unread} new`} tone="accent" /> : undefined}
          onPress={() => router.push(`${base}/chat/${c.id}` as never)} />
      ))}
      <Body muted>Messages are end-to-end encrypted. The server sees who talks with whom and when, never what is said.</Body>
    </Screen>
  );
}
