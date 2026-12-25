/** A board's columns with their tasks. Buttons move a task, so it works the same by touch, mouse and keyboard. */
import type { ReactNode } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import type { Task, Workboard, WorkboardColumn } from '@coactos/client-core';
import { Avatars } from './avatar';
import { useTheme } from './theme';
import { Badge, IconButton } from './ui';

const PRIORITY_TONE: Record<string, 'muted' | 'accent' | 'warm' | 'danger'> = { low: 'muted', medium: 'accent', high: 'warm', urgent: 'danger' };

/** `YYYY-MM-DD…` as a day, the same everywhere. */
export const day = (iso: string) => new Date(`${iso.slice(0, 10)}T12:00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });

export function BoardColumns({ board, openTask, move, addTo }: {
  board: Workboard; openTask: (taskId: string, columnId: string) => void;
  move: (taskId: string, columnId: string, position: number) => void; addTo?: (columnId: string) => ReactNode;
}) {
  const t = useTheme();
  const columns = [...board.columns].sort((a, b) => a.order - b.order);
  const inColumn = (id: string) => board.taskPositions.filter((p) => p.columnId === id).sort((a, b) => a.position - b.position);
  const arrow = (mark: string, label: string, to: (() => void) | null) => (
    <IconButton label={label} bordered={false} disabled={!to} icon={<Text style={{ color: t.accent, fontSize: 18, lineHeight: 22 }}>{mark}</Text>} onPress={() => to?.()} />
  );
  const card = (column: WorkboardColumn, i: number, task: Task, pos: number, total: number) => {
    const left = columns[i - 1], right = columns[i + 1];
    return (
      <View key={task.id} style={{ borderRadius: 14, borderWidth: 1, borderColor: t.border, backgroundColor: t.card, padding: 12, marginBottom: 8 }}>
        <Pressable accessibilityRole="button" onPress={() => openTask(task.id, column.id)}>
          <Text style={{ color: t.fg, fontSize: 16, lineHeight: 22, fontWeight: '600' }}>{task.name}</Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', marginTop: 5 }}>
            {task.priority === 'medium' ? null : <Badge label={`${task.priority[0].toUpperCase()}${task.priority.slice(1)}`} tone={PRIORITY_TONE[task.priority]} />}
            {task.roleName ? <Badge label={task.roleName} tone="accent" /> : null}
            {task.dueDate ? <Text style={{ color: t.muted, fontSize: 14 }}>Due {day(task.dueDate)}</Text> : null}
          </View>
        </Pressable>
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 6 }}>
          <Avatars people={task.assignees} size={28} max={3} />
          <View style={{ flexDirection: 'row' }}>
            {arrow('←', left ? `Move to ${left.name}` : 'Move left', left ? () => move(task.id, left.id, inColumn(left.id).length) : null)}
            {arrow('↑', 'Move up', pos > 0 ? () => move(task.id, column.id, pos - 1) : null)}
            {arrow('↓', 'Move down', pos < total - 1 ? () => move(task.id, column.id, pos + 1) : null)}
            {arrow('→', right ? `Move to ${right.name}` : 'Move right', right ? () => move(task.id, right.id, inColumn(right.id).length) : null)}
          </View>
        </View>
      </View>
    );
  };
  return (
    <ScrollView horizontal style={{ marginTop: 6 }} contentContainerStyle={{ gap: 12, paddingBottom: 12, alignItems: 'flex-start' }}>
      {columns.map((c, i) => {
        const list = inColumn(c.id);
        return (
          <View key={c.id} style={{ width: 284, backgroundColor: t.bubble, borderRadius: 18, padding: 10 }}>
            <Text accessibilityRole="header" style={{ color: t.deep, fontSize: 16, fontWeight: '700', paddingHorizontal: 4, paddingVertical: 6 }}>{c.name} <Text style={{ color: t.muted, fontWeight: '500' }}>{list.length}</Text></Text>
            {list.map((p, pos) => card(c, i, p.task, pos, list.length))}
            {addTo ? addTo(c.id) : null}
          </View>
        );
      })}
    </ScrollView>
  );
}
