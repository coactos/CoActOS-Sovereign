/**
 * A guided drafting conversation with the AI assistant. It asks one question
 * at a time; "Use this" turns the conversation into content for the form the
 * person came from, where they review it before saving anything.
 */
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import type { AiConversation, AiConversationKind } from '@coactos/client-core';
import { useOrg } from '../../../org-context';
import { handDraft } from '../../../ai-drafts';
import { Body, Button, ErrorText, Field, Markdown, Screen, useTheme } from '../../../ui';

const TITLES: Record<AiConversationKind, string> = {
  purpose: 'Our purpose, with the assistant', role: 'A role, with the assistant', agreement: 'An agreement, with the assistant', project: 'A project, with the assistant', general: 'Ask the assistant',
};

export default function AiDraft() {
  const t = useTheme();
  const router = useRouter();
  const params = useLocalSearchParams<{ kind: AiConversationKind; circleId?: string; name?: string; purpose?: string; description?: string; title?: string }>();
  const kind = params.kind;
  const { session } = useOrg();
  const [conversation, setConversation] = useState<AiConversation | null>(null);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState<'start' | 'say' | 'finish' | null>('start');
  const [error, setError] = useState<string | null>(null);
  const started = useRef(false);

  const run = async (what: 'start' | 'say' | 'finish', fn: (tok: string) => Promise<{ conversation: AiConversation }>) => {
    if (!session) return null;
    setBusy(what);
    setError(null);
    try {
      const r = await fn(await session.token());
      setConversation(r.conversation);
      return r.conversation;
    } catch (e) {
      setError((e as Error).message);
      return null;
    } finally {
      setBusy(null);
    }
  };

  useEffect(() => {
    if (!session || started.current) return;
    started.current = true;
    const { kind: _k, ...context } = params;
    void run('start', (tok) => session.api.startAiConversation(tok, kind, context));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session]);

  const send = async () => {
    if (!conversation || !text.trim()) return;
    const content = text.trim();
    setText('');
    setConversation({ ...conversation, messages: [...conversation.messages, { role: 'user', content }] });
    const c = await run('say', (tok) => session!.api.sayInAiConversation(tok, conversation.id, content));
    if (!c) setText(content);
  };
  const finish = async () => {
    if (!conversation) return;
    const c = await run('finish', (tok) => session!.api.finishAiConversation(tok, conversation.id));
    if (c?.output) {
      handDraft(kind, c.output);
      router.back();
    }
  };

  return (
    <Screen title={TITLES[kind] ?? 'The assistant'} onBack={() => router.back()}>
      <Body muted style={{ fontSize: 12 }}>
        AI-generated suggestions, for you to review. What you write here is sent to the organization’s AI provider; the conversation is only visible to you.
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
      {busy === 'start' || busy === 'say' ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginVertical: 8 }}>
          <ActivityIndicator />
          <Text style={{ color: t.muted, fontSize: 13 }}>The assistant is thinking… (a local model can take a little while)</Text>
        </View>
      ) : null}
      <ErrorText error={error} />
      {conversation && conversation.status === 'active' ? (
        <>
          <Field label="Your answer" value={text} onChangeText={setText} multiline maxLength={4000} />
          <View style={{ flexDirection: 'row', gap: 12 }}>
            <View style={{ flex: 1 }}><Button label="Send" onPress={() => void send()} disabled={!text.trim() || busy !== null} /></View>
            <View style={{ flex: 1 }}>
              <Button label={busy === 'finish' ? 'Writing the draft…' : 'Use this'} kind="secondary" onPress={() => void finish()}
                disabled={busy !== null || !conversation.messages.some((m) => m.role === 'user')} />
            </View>
          </View>
          <Body muted style={{ fontSize: 12, marginTop: 6 }}>“Use this” fills in the form with a draft; nothing is saved until you save the form.</Body>
        </>
      ) : null}
    </Screen>
  );
}
