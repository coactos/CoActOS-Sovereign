/** One workboard: kanban columns with task cards, movable by buttons (works on web + mobile). */
import { useState } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import type { Task, Workboard, WorkboardColumn } from '@coactos/client-core';
import { useLoad } from '../../../../use-load';
import { useOrg } from '../../../../org-context';
import { orgParam } from '../../../../session';
import { Badge, Body, Button, ErrorText, Field, IconButton, Screen, useTheme } from '../../../../ui';

const PRIORITY_TONE: Record<string, 'muted' | 'accent' | 'ok' | 'danger'> = {
  low: 'muted', medium: 'accent', high: 'ok', urgent: 'danger',
};

export default function Board() {
  const t = useTheme();
  const router = useRouter();
  const { id, circleId } = useLocalSearchParams<{ id: string; circleId: string }>();
  const { data, error, act, session } = useLoad(async (s, tok) => {
    const [wb, detail] = await Promise.all([s.api.workboard(tok, circleId, id), s.api.circle(tok, circleId)]);
    return { ...wb, can: detail.can };
  }, [id, circleId]);
  const [editing, setEditing] = useState(false);
  const base = session ? `/org/${orgParam(session.instance)}` : '';

  if (!data) return <Screen title="Board" onBack={() => router.back()}><ErrorText error={error} /></Screen>;
  const board = data.workboard as Workboard;
  const columns = [...board.columns].sort((a, b) => a.order - b.order);
  const byColumn = (cId: string) => board.taskPositions
    .filter((p) => p.columnId === cId)
    .sort((a, b) => a.position - b.position);
  const colIndex = (cId: string) => columns.findIndex((c) => c.id === cId);

  const move = (taskId: string, columnId: string, position: number) =>
    void act((s, tok) => s.api.moveTaskOnBoard(tok, circleId, id, taskId, columnId, position));

  const card = (column: WorkboardColumn, tsk: Task, pos: number) => {
    const total = byColumn(column.id).length;
    const i = colIndex(column.id);
    const left = i > 0 ? columns[i - 1] : null;
    const right = i < columns.length - 1 ? columns[i + 1] : null;
    return (
      <View key={tsk.id} style={{ borderRadius: 10, borderWidth: 1, borderColor: t.border, backgroundColor: t.card, padding: 10, marginBottom: 8 }}>
        <Pressable accessibilityRole="button" onPress={() => router.push(`${base}/task/${tsk.id}?circleId=${circleId}&boardId=${id}&columnId=${column.id}` as never)}>
          <Text style={{ color: t.fg, fontSize: 14, fontWeight: '600' }}>{tsk.name}</Text>
        </Pressable>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', marginTop: 6, gap: 4 }}>
          <Badge label={tsk.priority} tone={PRIORITY_TONE[tsk.priority]} />
          {tsk.dueDate ? <Text style={{ color: t.muted, fontSize: 12 }}>due {tsk.dueDate.slice(0, 10)}</Text> : null}
        </View>
        {tsk.assignees.length ? (
          <Text style={{ color: t.muted, fontSize: 12, marginTop: 4 }}>{tsk.assignees.map((a) => a.displayName).join(', ')}</Text>
        ) : null}
        <View style={{ flexDirection: 'row', gap: 2, marginTop: 8 }}>
          <IconButton label="Move left" bordered={false} icon={<Text style={{ color: left ? t.fg : t.border, fontSize: 16 }}>‹</Text>}
            onPress={() => left && move(tsk.id, left.id, byColumn(left.id).length)} />
          <IconButton label="Move up" bordered={false} icon={<Text style={{ color: pos > 0 ? t.fg : t.border, fontSize: 14 }}>▲</Text>}
            onPress={() => pos > 0 && move(tsk.id, column.id, pos - 1)} />
          <IconButton label="Move down" bordered={false} icon={<Text style={{ color: pos < total - 1 ? t.fg : t.border, fontSize: 14 }}>▼</Text>}
            onPress={() => pos < total - 1 && move(tsk.id, column.id, pos + 1)} />
          <IconButton label="Move right" bordered={false} icon={<Text style={{ color: right ? t.fg : t.border, fontSize: 16 }}>›</Text>}
            onPress={() => right && move(tsk.id, right.id, byColumn(right.id).length)} />
        </View>
      </View>
    );
  };

  if (editing) return <ColumnEditor board={board} circleId={circleId} onDone={() => setEditing(false)} />;

  return (
    <Screen title={board.name} onBack={() => router.back()}>
      <ErrorText error={error} />
      {data.can['group.edit'] ? (
        <Button label="Edit columns" kind="secondary" onPress={() => setEditing(true)} />
      ) : null}
      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginTop: 16 }} contentContainerStyle={{ paddingRight: 40 }}>
        {columns.map((col) => (
          <View key={col.id} style={{ width: 280, marginRight: 12 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 6 }}>
              <Text style={{ color: t.fg, fontWeight: '700' }}>{col.name}</Text>
              <Button label="+ Task" kind="link" onPress={() => router.push(`${base}/task/new?circleId=${circleId}&boardId=${id}&columnId=${col.id}` as never)} />
            </View>
            <View style={{ borderRadius: 12, padding: 8, borderWidth: 0.5, borderColor: t.border, minHeight: 120 }}>
              {byColumn(col.id).map((p, i) => card(col, p.task, i))}
              {byColumn(col.id).length === 0 ? <Text style={{ color: t.muted, fontSize: 12, padding: 8 }}>No tasks</Text> : null}
            </View>
          </View>
        ))}
      </ScrollView>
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
