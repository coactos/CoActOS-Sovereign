/**
 * A conversation. Messages are decrypted on this device; new ones arrive by
 * long polling while the screen is open.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Pressable, type ScrollView, Text, TextInput, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { isHateful, type ChatEngine, type ChatMessage, type ConversationDetail } from '@coactos/client-core';
import { useOrg } from '../../../../org-context';
import { whenInFront, whileInFront } from '../../../../notification-center';
import { orgParam } from '../../../../session';
import { Avatar } from '../../../../avatar';
import { DecisionInChat } from '../../../../decision-in-chat';
import { useReport } from '../../../../report';
import { CloseIcon, PlusIcon, SendIcon } from '../../../../icons';
import { CONTROL } from '../../../../theme';
import { Actions, ago, Body, Button, ConfirmButton, ErrorText, IconButton, Screen, useTheme } from '../../../../ui';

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

  // Whom this person blocked, which message's own menu is open, and which covered ones they opened anyway.
  const report = useReport();
  const [blocked, setBlocked] = useState<string[]>([]);
  const [chosen, setChosen] = useState<number | null>(null);
  const [shown, setShown] = useState<number[]>([]);
  const canBlock = Boolean(me?.safety);
  useEffect(() => {
    if (!session || !canBlock) return;
    void (async () => setBlocked((await session.api.safety(await session.token())).blocked.map((b) => b.did)))().catch(() => { /* nothing is covered */ });
  }, [session, canBlock]);
  const block = async (did: string, on: boolean) => {
    setError(null);
    try { setBlocked((await session!.api.setBlocked(await session!.token(), did, on)).blocked.map((b) => b.did)); setChosen(null); setMenu(false); }
    catch (e) { setError((e as Error).message); }
  };
  const [menu, setMenu] = useState(false);
  const other = detail?.kind === 'direct' ? detail.members.find((m) => m.did !== me?.did) : undefined;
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
              {other && canBlock ? (blocked.includes(other.did)
                ? <Button label={`Unblock ${other.displayName}`} kind="secondary" onPress={() => void block(other.did, false)} />
                : <ConfirmButton label={`Block ${other.displayName}`} kind="secondary" question={`Block ${other.displayName}? You can’t write to each other, and what they write in groups is covered. You can unblock them later.`} yes="Block" onConfirm={() => void block(other.did, true)} />) : null}
              {other && report ? <Button label={`Report ${other.displayName}`} kind="secondary" onPress={() => { setMenu(false); report({ subject: 'person', did: other.did, what: other.displayName }); }} /> : null}
              {detail?.kind === 'adhoc' ? (
                <ConfirmButton label="Leave conversation" kind="danger" question="Leave this conversation? You no longer see what is written in it. Someone in it has to add you again." yes="Leave" no="Stay" onConfirm={() => void (async () => {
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
        const body = c?.t === 'text' ? c.body : c && 'title' in c ? c.title : '';
        const covered = mine || shown.includes(m.seq) || m.removed ? null : blocked.includes(m.senderDid) ? 'From someone you blocked. Tap to read it.' : isHateful(body) ? 'This may hurt. Tap to read it.' : null;
        const goesOn = before && before.senderDid === m.senderDid && before.content?.t === 'text' && Date.parse(m.sentAt) - Date.parse(before.sentAt) < 5 * 60_000;
        return (
          <View key={m.seq} style={{ flexDirection: 'row', justifyContent: mine ? 'flex-end' : 'flex-start', gap: 9, marginTop: goesOn ? 4 : 14 }}>
            {mine ? null : goesOn ? <View style={{ width: 34 }} /> : <Avatar did={m.senderDid} name={m.senderName} size={34} />}
            <View style={{ flexShrink: 1, maxWidth: c?.t === 'decision' ? '100%' : '82%', flexGrow: c?.t === 'decision' ? 1 : 0, alignItems: mine ? 'flex-end' : 'flex-start' }}>
              {goesOn ? null : <Text style={{ color: t.muted, fontSize: 13, marginBottom: 3 }}>{mine ? '' : `${m.senderName}  `}{ago(m.sentAt)}</Text>}
              {covered ? (
                <Pressable accessibilityRole="button" onPress={() => setShown((s) => [...s, m.seq])} style={{ borderWidth: 1, borderColor: t.line, borderRadius: 17, paddingHorizontal: 14, paddingVertical: 9 }}>
                  <Text style={{ color: t.muted, fontSize: 15, fontStyle: 'italic' }}>{covered}</Text>
                </Pressable>
              ) : c?.t === 'decision' ? <DecisionInChat id={c.decisionId} title={c.title} /> : (
                <Pressable disabled={mine || !report || !c || c.t === 'vote'} accessibilityHint="Shows Report and Block" onPress={() => setChosen(chosen === m.seq ? null : m.seq)} style={{ backgroundColor: mine ? t.accent : t.bubble, borderRadius: 17, borderTopLeftRadius: mine ? 17 : 5, borderTopRightRadius: mine ? 5 : 17, paddingHorizontal: 14, paddingVertical: 9 }}>
                  {c === null ? <Text style={{ color: mine ? t.onAccent : t.muted, fontSize: 15, fontStyle: 'italic' }}>{m.error ?? 'Not readable on this device'}</Text>
                    : c.t === 'text' ? <Text selectable style={{ color: mine ? t.onAccent : t.fg, fontSize: 16, lineHeight: 22 }}>{c.body}</Text>
                      : c.t === 'vote' ? (
                        <Pressable accessibilityRole="link" onPress={() => router.push(`${base}/vote/${c.voteId}` as never)}>
                          <Text style={{ color: mine ? t.onAccent : t.muted, fontSize: 14 }}>Quick vote</Text>
                          <Text style={{ color: mine ? t.onAccent : t.fg, fontSize: 16, fontWeight: '700' }}>{c.title}</Text>
                          <Text style={{ color: mine ? t.onAccent : t.accent, fontSize: 15, fontWeight: '600', marginTop: 4 }}>Open the vote</Text>
                        </Pressable>
                      ) : <Text style={{ color: mine ? t.onAccent : t.muted, fontSize: 15 }}>Update the app to see this message.</Text>}
                </Pressable>
              )}
              {chosen === m.seq && report ? (
                <Actions>
                  <Button label="Report" kind="link" onPress={() => { setChosen(null); report({ subject: 'message', conversationId: id, seq: m.seq, quote: body, what: `A message from ${m.senderName}` }); }} />
                  {blocked.includes(m.senderDid)
                    ? <Button label="Unblock" kind="link" onPress={() => void block(m.senderDid, false)} />
                    : <ConfirmButton label={`Block ${m.senderName}`} question={`Block ${m.senderName}? You can’t write to each other, and what they write in groups is covered. You can unblock them later.`} yes="Block" onConfirm={() => void block(m.senderDid, true)} />}
                </Actions>
              ) : null}
            </View>
          </View>
        );
      })}
    </Screen>
  );
}
