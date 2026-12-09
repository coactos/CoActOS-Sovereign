/** A group's workboards (kanban). Members work them; admins create/manage boards. */
import { useState } from 'react';
import { View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { WORKBOARD_TEMPLATES, type Workboard } from '@coactos/client-core';
import { useLoad } from '../../../use-load';
import { orgParam } from '../../../session';
import { Body, Button, ErrorText, Field, Row, Screen, SectionTitle, Segmented, useTheme } from '../../../ui';
import { BoardIcon } from '../../../icons';

const BLANK = [{ id: 'todo', name: 'To Do', order: 0 }, { id: 'done', name: 'Done', order: 1 }];

export default function Workboards() {
  const t = useTheme();
  const router = useRouter();
  const { circleId } = useLocalSearchParams<{ circleId: string }>();
  const { data, error, act, session } = useLoad(async (s, tok) => {
    if (!circleId) return { boards: [], can: { 'group.edit': false } };
    const [boards, detail] = await Promise.all([s.api.workboards(tok, circleId), s.api.circle(tok, circleId)]);
    return { boards: boards.workboards, can: detail.can };
  }, [circleId]);
  const [name, setName] = useState('');
  const [preset, setPreset] = useState<'default' | 'simple-kanban' | 'blank'>('default');
  const [creating, setCreating] = useState(false);
  const base = session ? `/org/${orgParam(session.instance)}` : '';

  const create = () => {
    const template = WORKBOARD_TEMPLATES.find((t) => t.id === preset);
    const columns = preset === 'blank' ? BLANK : template!.columns;
    return act((s, tok) => s.api.createWorkboard(tok, circleId!, { name: name.trim() || (template?.name ?? 'Workboard'), columns }))
      .then((ok) => { if (ok) { setName(''); setCreating(false); } return ok; });
  };

  const row = (w: Workboard) => (
    <Row key={w.id} icon={<BoardIcon color={t.fg} size={20} />}
      title={w.name} subtitle={`${w.taskPositions.length} task${w.taskPositions.length === 1 ? '' : 's'}${w.isDefault ? ' · default' : ''}`}
      onPress={() => router.push(`${base}/workboard/${w.id}?circleId=${circleId}` as never)} />
  );

  return (
    <Screen title="Workboards" onBack={() => router.back()}>
      <ErrorText error={error} />
      {data?.can['group.edit'] ? (
        creating ? (
          <View style={{ marginBottom: 8 }}>
            <Segmented label="Start from" value={preset} options={[['default', 'Default'], ['simple-kanban', 'Simple Kanban'], ['blank', 'Blank']]} onChange={setPreset} />
            <Field label="Name" value={name} onChangeText={setName} placeholder="Sprint board" />
            <Button label="Create board" onPress={create} disabled={!name.trim()} />
            <Button label="Cancel" kind="link" onPress={() => setCreating(false)} />
          </View>
        ) : (
          <Button label="New board" kind="secondary" onPress={() => setCreating(true)} />
        )
      ) : null}
      <SectionTitle>Boards</SectionTitle>
      {data && !data.boards.length ? <Body muted>No boards yet{data.can['group.edit'] ? ' — create one above' : ''}.</Body> : null}
      {data?.boards.map(row)}
    </Screen>
  );
}
