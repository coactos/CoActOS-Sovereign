/**
 * The built-in helper: a chat that answers questions about using CoActOS and
 * the ideas behind self-management. It is scoped by its instructions to those
 * topics and declines anything unrelated. Unlike the drafting conversations it
 * does not fill in a form — it is just a chat (with a "New chat" to start over).
 */
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import type { AiConversation } from '@coactos/client-core';
import { useOrg } from '../../../org-context';
import { Body, Button, ErrorText, Field, Markdown, Screen, useTheme } from '../../../ui';

export default function Assistant() {
  const t = useTheme();
  const router = useRouter();
  const { session } = useOrg();
  const [conversation, setConversation] = useState<AiConversation | null>(null);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState<'start' | 'say' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const started = useRef(false);

  const start = async () => {
    if (!session) return;
    setBusy('start');
    setError(null);
    setConversation(null);
    try {
      const r = await session.api.startAiConversation(await session.token(), 'general', {});
      setConversation(r.conversation);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  useEffect(() => {
    if (!session || started.current) return;
    started.current = true;
    void start();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session]);

  const send = async () => {
    if (!conversation || !text.trim() || busy) return;
    const content = text.trim();
    setText('');
    setConversation({ ...conversation, messages: [...conversation.messages, { role: 'user', content }] });
    setBusy('say');
    setError(null);
    try {
      const r = await session!.api.sayInAiConversation(await session!.token(), conversation.id, content);
      setConversation(r.conversation);
    } catch (e) {
      setError((e as Error).message);
      setText(content);
    } finally {
      setBusy(null);
    }
  };

  return (
    <Screen title="Ask the assistant" onBack={() => router.back()}>
      <Body muted style={{ fontSize: 12 }}>
        This helper answers questions about using CoActOS and the ideas behind self-management. It stays on those
        topics and declines anything unrelated. What you write is sent to the organization’s AI provider and the
        conversation is only visible to you.
      </Body>
      {(conversation?.messages ?? []).map((m, i) => (
        <View key={i} style={{
          alignSelf: m.role === 'user' ? 'flex-end' : 'flex-start', maxWidth: '88%', marginVertical: 4, padding: 10, borderRadius: 12,
          backgroundColor: m.role === 'user' ? t.accent : t.card,
        }}>
          {m.role === 'user'
            ? <Text style={{ color: t.onAccent, fontSize: 15 }}>{m.content}</Text>
            : <Markdown text={m.content} />}
        </View>
      ))}
      {busy ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginVertical: 8 }}>
          <ActivityIndicator />
          <Text style={{ color: t.muted, fontSize: 13 }}>{busy === 'start' ? 'Starting…' : 'The assistant is thinking… (a local model can take a little while)'}</Text>
        </View>
      ) : null}
      <ErrorText error={error} />
      <Field label="Your question" value={text} onChangeText={setText} multiline maxLength={4000} />
      <View style={{ flexDirection: 'row', gap: 12 }}>
        <View style={{ flex: 1 }}><Button label="Send" onPress={() => void send()} disabled={!text.trim() || busy !== null} /></View>
        <View style={{ flex: 1 }}><Button label="New chat" kind="secondary" onPress={() => void start()} disabled={busy !== null} /></View>
      </View>
    </Screen>
  );
}