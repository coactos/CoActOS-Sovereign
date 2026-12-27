/**
 * A conversation. Messages are decrypted on this device; new ones arrive by
 * long polling while the screen is open.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Pressable, type ScrollView, Text, TextInput, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import type { ChatEngine, ChatMessage, ConversationDetail } from '@coactos/client-core';
import { useOrg } from '../../../../org-context';
import { whenInFront, whileInFront } from '../../../../notification-center';
import { orgParam } from '../../../../session';
import { Avatar } from '../../../../avatar';
import { DecisionInChat } from '../../../../decision-in-chat';
import { CloseIcon, PlusIcon, SendIcon } from '../../../../icons';
import { CONTROL } from '../../../../theme';
import { Actions, ago, Body, Button, ErrorText, IconButton, Screen, useTheme } from '../../../../ui';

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
          await whenInFront();
          if (stopped) break;
          const r = await session.api.chatEvents(await session.token(), lastSeq.current, 25, whileInFront()).catch(() => null);
          if (stopped) break;
          if (!r) { if (!whileInFront().aborted) await new Promise((ok) => setTimeout(ok, 3000)); continue; }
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

  const [menu, setMenu] = useState(false);
  const inGroup = detail?.kind === 'group';
  const canSend = Boolean(engine && text.trim()) && !busy;
  return (
    <Screen title={detail?.title || 'Conversation'} onBack={() => router.back()} scroller={scroll} onContentSizeChange={() => scroll.current?.scrollToEnd({ animated: false })}
      footer={(
        <>
          <ErrorText error={error} />
          {menu ? (
            <Actions>
              {inGroup ? <Button label="Propose a decision" onPress={() => { setMenu(false); router.push(`${base}/new-decision?conversationId=${id}` as never); }} /> : null}
              <Button label="Start a quick vote" kind="secondary" onPress={() => { setMenu(false); router.push(`${base}/new-vote?conversationId=${id}` as never); }} />
              {detail?.kind === 'adhoc' ? (
                <Button label="Leave conversation" kind="danger" onPress={() => void (async () => {
                  await session!.api.changeConversationMembers(await session!.token(), id, { leave: true });
                  router.back();
                })()} />
              ) : null}
            </Actions>
          ) : null}
          <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 8 }}>
            <IconButton label={menu ? 'Close' : 'Propose a decision or start a vote'} icon={menu ? <CloseIcon color={t.accent} size={20} /> : <PlusIcon color={t.accent} size={22} />} onPress={() => setMenu(!menu)} />
            <TextInput value={text} onChangeText={setText} placeholder="Message" accessibilityLabel="Message" placeholderTextColor={t.muted} multiline numberOfLines={1}
              style={{ flex: 1, borderWidth: 1, borderColor: t.line, borderRadius: CONTROL / 2, paddingHorizontal: 16, paddingVertical: 10, color: t.fg, backgroundColor: t.card, fontSize: 16, lineHeight: 22, minHeight: CONTROL, maxHeight: 130 }} />
            <Pressable onPress={send} disabled={!canSend} accessibilityRole="button" accessibilityLabel="Send" aria-disabled={!canSend} aria-busy={busy}
              style={({ pressed }) => ({ width: CONTROL, height: CONTROL, borderRadius: CONTROL / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: t.accent, opacity: canSend ? (pressed ? 0.75 : 1) : 0.4 })}>
              <SendIcon color={t.onAccent} size={20} />
            </Pressable>
          </View>
        </>
      )}>
      {detail ? <Body muted>{detail.members.length > 6 ? `${detail.members.length} members` : detail.members.map((m) => m.displayName).join(', ')}. Only people in this chat can read it.</Body> : null}
      {messages.length === 0 && engine ? <Body muted>No messages yet.</Body> : null}
      {messages.map((m, i) => {
        const mine = m.senderDid === me?.did;
        const c = m.content;
        // The same person going on shortly after: no need to say again who it is.
        const before = messages[i - 1];
        const goesOn = before && before.senderDid === m.senderDid && before.content?.t === 'text' && Date.parse(m.sentAt) - Date.parse(before.sentAt) < 5 * 60_000;
        return (
          <View key={m.seq} style={{ flexDirection: 'row', justifyContent: mine ? 'flex-end' : 'flex-start', gap: 9, marginTop: goesOn ? 4 : 14 }}>
            {mine ? null : goesOn ? <View style={{ width: 34 }} /> : <Avatar did={m.senderDid} name={m.senderName} size={34} />}
            <View style={{ flexShrink: 1, maxWidth: c?.t === 'decision' ? '100%' : '82%', flexGrow: c?.t === 'decision' ? 1 : 0, alignItems: mine ? 'flex-end' : 'flex-start' }}>
              {goesOn ? null : <Text style={{ color: t.muted, fontSize: 13, marginBottom: 3 }}>{mine ? '' : `${m.senderName}  `}{ago(m.sentAt)}</Text>}
              {c?.t === 'decision' ? <DecisionInChat id={c.decisionId} title={c.title} /> : (
                <View style={{ backgroundColor: mine ? t.accent : t.bubble, borderRadius: 17, borderTopLeftRadius: mine ? 17 : 5, borderTopRightRadius: mine ? 5 : 17, paddingHorizontal: 14, paddingVertical: 9 }}>
                  {c === null ? <Text style={{ color: mine ? t.onAccent : t.muted, fontSize: 15, fontStyle: 'italic' }}>{m.error ?? 'Not readable on this device'}</Text>
                    : c.t === 'text' ? <Text selectable style={{ color: mine ? t.onAccent : t.fg, fontSize: 16, lineHeight: 22 }}>{c.body}</Text>
                      : c.t === 'vote' ? (
                        <Pressable accessibilityRole="link" onPress={() => router.push(`${base}/vote/${c.voteId}` as never)}>
                          <Text style={{ color: mine ? t.onAccent : t.muted, fontSize: 14 }}>Quick vote</Text>
                          <Text style={{ color: mine ? t.onAccent : t.fg, fontSize: 16, fontWeight: '700' }}>{c.title}</Text>
                          <Text style={{ color: mine ? t.onAccent : t.accent, fontSize: 15, fontWeight: '600', marginTop: 4 }}>Open the vote</Text>
                        </Pressable>
                      ) : <Text style={{ color: mine ? t.onAccent : t.muted, fontSize: 15 }}>Update the app to see this message.</Text>}
                </View>
              )}
            </View>
          </View>
        );
      })}
    </Screen>
  );
}
