/** Create or edit a document: title, type, rich markdown body with a formatting bar, activity log. */
import { useEffect, useState } from 'react';
import { Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { DOCUMENT_TYPE_LABELS, DOCUMENT_TYPES, type DocumentDetail, type DocumentEvent, type DocumentType } from '@coactos/client-core';
import { useLoad } from '../../../../use-load';
import { Body, Button, ErrorText, Field, Markdown, Screen, SectionTitle, Segmented, useTheme } from '../../../../ui';

type Sel = { start: number; end: number };

export default function DocumentScreen() {
  const t = useTheme();
  const router = useRouter();
  const { id, circleId } = useLocalSearchParams<{ id: string; circleId?: string }>();
  const isNew = id === 'new';
  const scope = circleId as string | undefined;

  const { data, error, act } = useLoad(async (s, tok) => {
    const existing = isNew ? null : (await s.api.document(tok, id, scope)).document;
    const events = isNew ? [] : (await s.api.documentEvents(tok, id, scope)).events;
    return { existing, events };
  }, [id, circleId]);

  const [title, setTitle] = useState('');
  const [docType, setDocType] = useState<DocumentType>('note');
  const [description, setDescription] = useState('');
  const [tags, setTags] = useState('');
  const [content, setContent] = useState('');
  const [sel, setSel] = useState<Sel>({ start: 0, end: 0 });
  const [preview, setPreview] = useState(false);

  useEffect(() => {
    const e = data?.existing as DocumentDetail | undefined;
    if (!e) return;
    setTitle(e.title); setDocType(e.docType); setDescription(e.description); setTags(e.tags.join(', ')); setContent(e.content);
  }, [data?.existing]);

  // ── markdown formatting bar ──────────────────────────────────────────────
  const wrap = (before: string, after: string) => {
    const s = sel.start, e = sel.end;
    const picked = content.slice(s, e) || 'text';
    setContent(content.slice(0, s) + before + picked + after + content.slice(e));
    setSel({ start: s + before.length, end: s + before.length + picked.length });
  };
  const prefix = (mark: string) => {
    const lineStart = content.lastIndexOf('\n', sel.start - 1) + 1;
    setContent(content.slice(0, lineStart) + mark + content.slice(lineStart));
    setSel({ start: sel.start + mark.length, end: sel.end + mark.length });
  };

  const build = () => {
    const t2 = title.trim();
    if (!t2) return null;
    return { title: t2, description: description.trim(), content, docType, tags: tags.split(',').map((s) => s.trim()).filter(Boolean) };
  };
  const save = () => {
    const body = build();
    if (!body) return Promise.resolve(false);
    return act((s, tok) => (isNew ? s.api.createDocument(tok, scope, body) : s.api.updateDocument(tok, id, body, scope))).then((ok) => { if (ok) router.back(); return ok; });
  };
  const remove = () => act((s, tok) => s.api.deleteDocument(tok, id, scope)).then((ok) => ok && router.back());

  const fmt = (label: string, on: () => void, strong = false) => (
    <Pressable key={label} accessibilityRole="button" onPress={on}
      style={{ paddingHorizontal: 12, paddingVertical: 7, borderRadius: 7, borderWidth: 1, borderColor: t.border, backgroundColor: t.card, marginRight: 6 }}>
      <Text style={{ color: t.fg, fontSize: 13, fontWeight: strong ? '800' : '400' }}>{label}</Text>
    </Pressable>
  );

  return (
    <Screen title={isNew ? 'New document' : 'Document'} onBack={() => router.back()}>
      <ScrollView>
        <ErrorText error={error} />
        <Field label="Title" value={title} onChangeText={setTitle} placeholder="Document title" />
        <Segmented label="Type" value={docType}
          options={DOCUMENT_TYPES.map((d) => [d, DOCUMENT_TYPE_LABELS[d]] as [DocumentType, string]).slice(0, 8)}
          onChange={setDocType} />
        <Field label="Description" value={description} onChangeText={setDescription} placeholder="What this is about" multiline />
        <Field label="Tags (comma-separated)" value={tags} onChangeText={setTags} placeholder="roadmap, governance" />

        <SectionTitle>Body</SectionTitle>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', marginBottom: 10 }}>
          {fmt('B', () => wrap('**', '**'), true)}
          {fmt('I', () => wrap('_', '_'))}
          {fmt('code', () => wrap('`', '`'))}
          {fmt('link', () => wrap('[', '](https://)'))}
          {fmt('H1', () => prefix('# '), true)}
          {fmt('H2', () => prefix('## '), true)}
          {fmt('•', () => prefix('- '))}
          {fmt('1.', () => prefix('1. '))}
          {fmt('“', () => prefix('> '))}
          <Pressable accessibilityRole="button" onPress={() => setPreview((p) => !p)}
            style={{ paddingHorizontal: 12, paddingVertical: 7, borderRadius: 7, borderWidth: 1, borderColor: t.accent, marginLeft: 'auto' }}>
            <Text style={{ color: t.accent, fontSize: 13, fontWeight: '600' }}>{preview ? 'Edit' : 'Preview'}</Text>
          </Pressable>
        </View>

        {preview ? (
          <View style={{ borderWidth: 1, borderColor: t.border, borderRadius: 12, padding: 14, minHeight: 200 }}>
            <Markdown text={content || '*Nothing written yet.*'} />
          </View>
        ) : (
          <TextInput
            multiline value={content} onChangeText={setContent} selection={sel} onSelectionChange={(e) => setSel(e.nativeEvent.selection)}
            placeholder="Write in markdown…" placeholderTextColor={t.muted}
            style={{ minHeight: 240, textAlignVertical: 'top', color: t.fg, fontSize: 15, lineHeight: 22, borderWidth: 1, borderColor: t.border, borderRadius: 12, padding: 14, backgroundColor: t.card }}
          />
        )}

        <Button label={isNew ? 'Create document' : 'Save changes'} onPress={save} disabled={!title.trim() || preview} />
        {!isNew ? <Button label="Delete document" kind="link" onPress={remove} /> : null}

        {!isNew && data?.events.length ? (
          <>
            <SectionTitle>Activity</SectionTitle>
            {data.events.map((ev: DocumentEvent) => (
              <Text key={ev.id} style={{ color: t.muted, fontSize: 13, marginBottom: 6 }}>
                {new Date(ev.at).toLocaleString()} · {ev.actorDisplayName ?? 'Someone'} {ev.kind === 'created' ? 'created' : 'edited'} {ev.note}
              </Text>
            ))}
          </>
        ) : null}
      </ScrollView>
    </Screen>
  );
}