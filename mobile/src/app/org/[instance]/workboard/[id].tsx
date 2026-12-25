/** One workboard: kanban columns with task cards, movable by buttons (works on web + mobile). */
import { useState } from 'react';
import { Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import type { Workboard, WorkboardColumn } from '@coactos/client-core';
import { useLoad } from '../../../../use-load';
import { BoardColumns } from '../../../../board-columns';
import { useOrg } from '../../../../org-context';
import { orgParam } from '../../../../session';
import { Body, Button, ErrorText, Field, IconButton, Screen, useTheme } from '../../../../ui';

export default function Board() {
  const router = useRouter();
  const { id, circleId } = useLocalSearchParams<{ id: string; circleId: string }>();
  const { data, error, act, session, reload } = useLoad(async (s, tok) => {
    const [wb, detail] = await Promise.all([s.api.workboard(tok, circleId, id), s.api.circle(tok, circleId)]);
    return { ...wb, can: detail.can };
  }, [id, circleId]);
  const [editing, setEditing] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const base = session ? `/org/${orgParam(session.instance)}` : '';

  if (!data) return <Screen title="Board" onBack={() => router.back()}><ErrorText error={error} /></Screen>;
  const board = data.workboard as Workboard;
  if (editing) return <ColumnEditor board={board} circleId={circleId} onDone={() => { setEditing(false); void reload(); }} />;

  return (
    <Screen title={board.name} onBack={() => router.back()} wide>
      <ErrorText error={error} />
      {notice ? <Body>{notice}</Body> : null}
      {data.can['group.edit'] ? <Button label="Edit columns" kind="secondary" onPress={() => setEditing(true)} /> : null}
      <BoardColumns board={board}
        openTask={(taskId, columnId) => router.push(`${base}/task/${taskId}?circleId=${circleId}&boardId=${id}&columnId=${columnId}` as never)}
        move={(taskId, columnId, position) => void act(async (s, tok) => {
          const r = await s.api.moveTaskOnBoard(tok, circleId, id, taskId, columnId, position);
          setNotice(r.request ? `“${r.task.name}” is waiting for approval to be finished. It stays here until then.` : null);
        })}
        addTo={(columnId) => <Button label="Add a task" kind="link" onPress={() => router.push(`${base}/task/new?circleId=${circleId}&boardId=${id}&columnId=${columnId}` as never)} />} />
    </Screen>
  );
}

/** Admin-only: rename, reorder, add and remove columns, then save the whole set. */
function ColumnEditor({ board, circleId, onDone }: { board: Workboard; circleId: string; onDone: () => void }) {
  const t = useTheme();
  const { session } = useOrg();
  const [columns, setColumns] = useState<WorkboardColumn[]>(() => [...board.columns].sort((a, b) => a.order - b.order));
  const [error, setError] = useState<string | null>(null);

  const rename = (id: string, name: string) => setColumns((cs) => cs.map((c) => (c.id === id ? { ...c, name } : c)));
  const move = (index: number, dir: -1 | 1) => setColumns((cs) => {
    const next = [...cs];
    const j = index + dir;
    if (j < 0 || j >= next.length) return cs;
    [next[index], next[j]] = [next[j], next[index]];
    return next;
  });
  const add = () => setColumns((cs) => [...cs, { id: `col-${Date.now()}`, name: '', order: cs.length }]);
  const remove = (id: string) => setColumns((cs) => cs.filter((c) => c.id !== id));

  const save = async () => {
    if (!session) return;
    setError(null);
    try {
      const cols = columns.map((c, i) => ({ id: c.id, name: c.name.trim(), order: i }));
      await session.api.updateWorkboard(await session.token(), circleId, board.id, { columns: cols });
      onDone();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  return (
    <Screen title="Edit columns" onBack={onDone}>
      <ErrorText error={error} />
      <Body muted>Rename, add, remove or reorder columns. Renaming a column moves its tasks with it.</Body>
      {columns.map((c, i) => (
        <View key={c.id} style={{ flexDirection: 'row', alignItems: 'center', marginBottom: 8 }}>
          <View style={{ flex: 1 }}>
            <Field label={i === 0 ? 'Column' : ''} value={c.name} onChangeText={(v) => rename(c.id, v)} placeholder="Column name" />
          </View>
          <IconButton label="Move up" bordered={false} icon={<Text style={{ color: i > 0 ? t.fg : t.border, fontSize: 14 }}>▲</Text>} onPress={() => move(i, -1)} />
          <IconButton label="Move down" bordered={false} icon={<Text style={{ color: i < columns.length - 1 ? t.fg : t.border, fontSize: 14 }}>▼</Text>} onPress={() => move(i, 1)} />
          <IconButton label="Remove" bordered={false} icon={<Text style={{ color: t.danger, fontSize: 16 }}>✕</Text>} onPress={() => remove(c.id)} />
        </View>
      ))}
      <Button label="Add column" kind="secondary" onPress={add} />
      <Button label="Save columns" onPress={save} disabled={columns.some((c) => !c.name.trim()) || columns.length === 0} />
      <Button label="Cancel" kind="link" onPress={onDone} />
    </Screen>
  );
}
