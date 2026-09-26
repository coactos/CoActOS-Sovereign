/**
 * A conversation. Messages are decrypted on this device; new ones arrive by
 * long polling while the screen is open.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { ScrollView, Text, TextInput, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import type { ChatEngine, ChatMessage, ConversationDetail } from '@coactos/client-core';
import { useOrg } from '../../../../org-context';
import { orgParam } from '../../../../session';
import { Button, ErrorText, Screen, useTheme } from '../../../../ui';

export default function Conversation() {
  const t = useTheme();
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id: string }>();
  const { session, me } = useOrg();
  const [engine, setEngine] = useState<ChatEngine | null>(null);
  const [detail, setDetail] = useState<ConversationDetail | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const lastSeq = useRef(0);
  const scroll = useRef<ScrollView>(null);
  const base = session ? `/org/${orgParam(session.instance)}` : '';

  // One fetch at a time (sending and the live loop both ask), and never the same message twice.
  const inFlight = useRef<Promise<void>>(Promise.resolve());
  const fetchNew = useCallback((e: ChatEngine) => {
    const run = async () => {
      for (;;) {
        const batch = await e.messages(id, lastSeq.current);
        if (!batch.length) break;
        lastSeq.current = batch[batch.length - 1].seq;
        setMessages((prev) => {
          const seen = new Set(prev.map((m) => m.seq));
          return [...prev, ...batch.filter((m) => !seen.has(m.seq))];
        });
        if (batch.length < 200) break;
      }
      if (session && lastSeq.current) await session.api.markChatRead(await session.token(), id, lastSeq.current).catch(() => {});
    };
    inFlight.current = inFlight.current.then(run, run);
    return inFlight.current;
  }, [id, session]);

  // Open the engine, load history, then wait for news until the screen closes.
  useEffect(() => {
    if (!session) return;
    let stopped = false;
    void (async () => {
      try {
        const e = await session.chat();
        if (stopped) return;
        setEngine(e);
        setDetail(await session.api.chatConversation(await session.token(), id));
        await fetchNew(e);
        while (!stopped) {
          const r = await session.api.chatEvents(await session.token(), lastSeq.current, 25).catch(() => null);
          if (stopped) break;
          if (!r) { await new Promise((ok) => setTimeout(ok, 3000)); continue; }
          if (r.events.some((x) => x.type === 'epoch' && x.conversationId === id)) setDetail(await session.api.chatConversation(await session.token(), id));
          if (r.latestSeq > lastSeq.current) await fetchNew(e);
        }
      } catch (err) {
        if (!stopped) setError((err as Error).message);
      }
    })();
    return () => { stopped = true; };
  }, [session, id, fetchNew]);

  const send = async () => {
    if (!engine || !text.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await engine.send(id, { t: 'text', body: text.trim() });
      setText('');
      await fetchNew(engine);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen title={detail?.title || 'Conversation'} onBack={() => router.back()}>
      {detail ? (
        <Text style={{ color: t.muted, fontSize: 13, marginBottom: 8 }}>
          {detail.members.map((m) => m.displayName).join(', ')} · end-to-end encrypted
        </Text>
      ) : null}
      <ErrorText error={error} />
      <ScrollView ref={scroll} style={{ maxHeight: 520 }} onContentSizeChange={() => scroll.current?.scrollToEnd({ animated: false })}>
        {messages.length === 0 && engine ? <Text style={{ color: t.muted, marginVertical: 12 }}>No messages yet.</Text> : null}
        {messages.map((m) => {
          const mine = m.senderDid === me?.did;
          return (
            <View key={m.seq} style={{ alignSelf: mine ? 'flex-end' : 'flex-start', maxWidth: '85%', marginVertical: 4 }}>
              {!mine ? <Text style={{ color: t.muted, fontSize: 12, marginBottom: 2 }}>{m.senderName}</Text> : null}
              <View style={{ backgroundColor: mine ? t.accent : t.card, borderRadius: 14, paddingHorizontal: 12, paddingVertical: 8 }}>
                {m.content === null
                  ? <Text style={{ color: mine ? t.onAccent : t.muted, fontStyle: 'italic' }}>🔒 {m.error ?? 'Not readable on this device'}</Text>
                  : m.content.t === 'text'
                    ? <Text style={{ color: mine ? t.onAccent : t.fg, fontSize: 15 }}>{m.content.body}</Text>
                    : (
                      <View>
                        <Text style={{ color: mine ? t.onAccent : t.fg, fontWeight: '600' }}>Vote: {m.content.title}</Text>
                        <Text style={{ color: mine ? t.onAccent : t.accent, textDecorationLine: 'underline' }}
                          onPress={() => router.push(`${base}/vote/${(m.content as { voteId: string }).voteId}` as never)}>Open the vote</Text>
                      </View>
                    )}
              </View>
              <Text style={{ color: t.muted, fontSize: 11, alignSelf: mine ? 'flex-end' : 'flex-start' }}>{new Date(m.sentAt).toLocaleTimeString()}</Text>
            </View>
          );
        })}
      </ScrollView>
      <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 8, marginTop: 8 }}>
        <TextInput value={text} onChangeText={setText} placeholder="Message" placeholderTextColor={t.muted} multiline
          style={{ flex: 1, borderWidth: 1, borderColor: t.border, borderRadius: 18, paddingHorizontal: 14, paddingVertical: 8, color: t.fg, fontSize: 16, maxHeight: 120 }} />
        <View style={{ width: 90 }}><Button label="Send" onPress={send} busy={busy} disabled={!engine || !text.trim()} /></View>
      </View>
      <View style={{ flexDirection: 'row', gap: 16 }}>
        <Button label="Start a vote here" kind="link" onPress={() => router.push(`${base}/new-vote?conversationId=${id}` as never)} />
        {detail?.kind === 'adhoc' ? (
          <Button label="Leave conversation" kind="link" onPress={() => void (async () => {
            await session!.api.changeConversationMembers(await session!.token(), id, { leave: true });
            router.back();
          })()} />
        ) : null}
      </View>
    </Screen>
  );
}
