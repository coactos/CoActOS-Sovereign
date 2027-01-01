/** The comments on a task, by members and AI agents. */
import { useState } from 'react';
import { Text, View } from 'react-native';
import { nameOf } from './agent-words';
import { Avatar } from './avatar';
import { useLoad } from './use-load';
import { ago, Body, Button, ConfirmButton, Card, ErrorText, Field, SectionTitle, useTheme } from './ui';

export function TaskComments({ circleId, taskId }: { circleId: string; taskId: string }) {
  const t = useTheme();
  const { data, error, act } = useLoad((s, tok) => s.api.taskComments(tok, circleId, taskId), [circleId, taskId]);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const send = () => {
    setBusy(true);
    void act((s, tok) => s.api.addTaskComment(tok, circleId, taskId, text.trim())).then((ok) => { if (ok) setText(''); }).finally(() => setBusy(false));
  };
  return (
    <>
      <SectionTitle>Comments{data?.comments.length ? ` (${data.comments.length})` : ''}</SectionTitle>
      <ErrorText error={error} />
      {data?.comments.map((c) => (
        <Card key={c.id}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
            <Avatar did={c.author.did} name={c.author.displayName} size={28} />
            <Text style={{ color: t.fg, fontSize: 16, fontWeight: '600', flex: 1 }}>{nameOf(c.author)}</Text>
            <Text style={{ color: t.muted, fontSize: 14 }}>{ago(c.createdAt)}</Text>
          </View>
          <Body style={{ marginTop: 8, marginBottom: 0 }}>{c.content}</Body>
          {c.mine ? <ConfirmButton label="Remove" question="Remove your comment? It cannot be brought back." yes="Remove" onConfirm={() => void act((s, tok) => s.api.removeTaskComment(tok, circleId, taskId, c.id))} /> : null}
        </Card>
      ))}
      <Field label="Add a comment" value={text} onChangeText={setText} multiline maxLength={8000} />
      <Button label="Comment" kind="secondary" busy={busy} disabled={!text.trim()} onPress={send} />
    </>
  );
}
