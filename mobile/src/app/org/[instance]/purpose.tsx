/** The organization's purpose (mission, vision, values) and every earlier version. */
import { useState } from 'react';
import { Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import type { PurposeValue, PurposeVersion } from '@coactos/client-core';
import { useLoad } from '../../../use-load';
import { orgParam } from '../../../session';
import { Body, Button, Card, ErrorText, Field, Screen, SectionTitle, useTheme } from '../../../ui';
import { DraftWithAssistant, useDraft } from '../../../ai-drafts';

export default function Purpose() {
  const t = useTheme();
  const router = useRouter();
  const { data, error, act, session } = useLoad((s, tok) => s.api.purpose(tok), []);
  const base = session ? `/org/${orgParam(session.instance)}` : '';
  const [editing, setEditing] = useState(false);
  const [open, setOpen] = useState<number | null>(null);

  const p = data?.purpose ?? null;
  return (
    <Screen title="Purpose" onBack={() => router.back()}>
      <ErrorText error={error} />
      {data && !p ? <Body muted>No purpose written yet.{data.you.canEdit ? '' : ' An admin can write it.'}</Body> : null}
      {p && !editing ? <PurposeText p={p} /> : null}
      {p && !editing ? (
        <Text style={{ color: t.muted, fontSize: 12, marginBottom: 8 }}>
          Version {p.version} · {p.changedBy} · {new Date(p.createdAt).toLocaleDateString()}{p.changeReason ? ` · ${p.changeReason}` : ''}
        </Text>
      ) : null}
      {p?.decision && !editing ? <Button label={`Adopted by “${p.decision.title}”`} kind="link" onPress={() => router.push(`${base}/decision/${p.decision!.id}` as never)} /> : null}
      {data?.you.canEdit && !editing ? <Button label={p ? 'Change the purpose' : 'Write the purpose'} onPress={() => setEditing(true)} /> : null}
      {editing ? (
        <Editor current={p} onCancel={() => setEditing(false)}
          onSave={(body) => act((s, tok) => s.api.updatePurpose(tok, body)).then((ok) => { if (ok) setEditing(false); return ok; })} />
      ) : null}

      {data && data.history.length > 1 ? (
        <>
          <SectionTitle>Earlier versions</SectionTitle>
          {data.history.slice(1).map((h) => (
            <View key={h.version} style={{ borderBottomWidth: 0.5, borderColor: t.border, paddingVertical: 6 }}>
              <Button kind="link" label={`Version ${h.version} · ${h.changedBy} · ${new Date(h.createdAt).toLocaleDateString()}`}
                onPress={() => setOpen(open === h.version ? null : h.version)} />
              {h.changeReason ? <Text style={{ color: t.muted, fontSize: 13 }}>{h.changeReason}</Text> : null}
              {open === h.version ? <PurposeText p={h} /> : null}
            </View>
          ))}
        </>
      ) : null}
    </Screen>
  );
}

function PurposeText({ p }: { p: PurposeVersion }) {
  const t = useTheme();
  const block = (label: string, text: string) => text ? (
    <View style={{ marginBottom: 10 }}>
      <Text style={{ color: t.muted, fontSize: 12 }}>{label}</Text>
      <Text style={{ color: t.fg, fontSize: 17, lineHeight: 24 }} selectable>{text}</Text>
    </View>
  ) : null;
  return (
    <Card>
      {block('MISSION', p.mission)}
      {block('VISION', p.vision)}
      {p.values.length ? (
        <View>
          <Text style={{ color: t.muted, fontSize: 12 }}>VALUES</Text>
          {p.values.map((v) => (
            <Text key={v.name} style={{ color: t.fg, fontSize: 15, marginTop: 4 }}>
              <Text style={{ fontWeight: '600' }}>{v.name}</Text>{v.description ? ` — ${v.description}` : ''}
            </Text>
          ))}
        </View>
      ) : null}
      {p.keywords.length ? <Text style={{ color: t.muted, fontSize: 13, marginTop: 8 }}>{p.keywords.join(' · ')}</Text> : null}
    </Card>
  );
}

function Editor({ current, onSave, onCancel }: {
  current: PurposeVersion | null; onCancel: () => void;
  onSave: (body: { mission: string; vision: string; values: PurposeValue[]; keywords: string[]; changeReason: string }) => Promise<boolean>;
}) {
  const [mission, setMission] = useState(current?.mission ?? '');
  const [vision, setVision] = useState(current?.vision ?? '');
  const [values, setValues] = useState<PurposeValue[]>(current?.values.length ? current.values : [{ name: '', description: '' }]);
  const [keywords, setKeywords] = useState((current?.keywords ?? []).join(', '));
  const [reason, setReason] = useState('');
  useDraft('purpose', (o) => {
    if (o.mission) setMission(o.mission);
    if (o.vision) setVision(o.vision);
    if (o.values?.length) setValues(o.values);
    if (o.keywords?.length) setKeywords(o.keywords.join(', '));
    if (o.summary && current) setReason(`Worked out with the assistant: ${o.summary}`.slice(0, 1000));
  });
  const setValue = (i: number, v: Partial<PurposeValue>) => setValues(values.map((x, j) => (j === i ? { ...x, ...v } : x)));
  return (
    <Card>
      <DraftWithAssistant kind="purpose" context={{}} />
      <Field label="Mission — why we exist" value={mission} onChangeText={setMission} multiline maxLength={2000} placeholder="We exist to…" />
      <Field label="Vision — the future we work toward" value={vision} onChangeText={setVision} multiline maxLength={2000} placeholder="We envision…" />
      {values.map((v, i) => (
        <View key={i} style={{ flexDirection: 'row', gap: 8 }}>
          <View style={{ flex: 2 }}><Field label={`Value ${i + 1}`} value={v.name} onChangeText={(name) => setValue(i, { name })} maxLength={80} /></View>
          <View style={{ flex: 3 }}><Field label="What it means" value={v.description} onChangeText={(description) => setValue(i, { description })} maxLength={500} /></View>
        </View>
      ))}
      <View style={{ flexDirection: 'row', gap: 16 }}>
        {values.length < 20 ? <Button label="Add a value" kind="link" onPress={() => setValues([...values, { name: '', description: '' }])} /> : null}
        {values.length > 1 ? <Button label="Remove the last" kind="link" onPress={() => setValues(values.slice(0, -1))} /> : null}
      </View>
      <Field label="Keywords (comma-separated)" value={keywords} onChangeText={setKeywords} autoCapitalize="none" />
      {current ? <Field label="Why the change (kept in the history)" value={reason} onChangeText={setReason} maxLength={1000} /> : null}
      <Body muted style={{ fontSize: 13 }}>Everyone in the organization is told, and the earlier version stays readable.</Body>
      <View style={{ flexDirection: 'row', gap: 12 }}>
        <View style={{ flex: 1 }}>
          <Button label="Save" onPress={() => void onSave({
            mission, vision, values: values.filter((v) => v.name.trim()), keywords: keywords.split(',').map((k) => k.trim()).filter(Boolean), changeReason: reason,
          })} />
        </View>
        <View style={{ flex: 1 }}><Button label="Cancel" kind="secondary" onPress={onCancel} /></View>
      </View>
    </Card>
  );
}
