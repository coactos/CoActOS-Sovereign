/** Writing a document: title, description, tags, a markdown body with a formatting bar, and its history. Where it is kept is up to the caller. */
import { useEffect, useState, type ReactNode } from 'react';
import { Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import { Actions, Body, Button, Field, Markdown, SectionTitle, useTheme } from './ui';

type Sel = { start: number; end: number };

export interface DocumentFields { title: string; description: string; content: string; tags: string[] }

export function DocumentEditor({ existing, onSave, onRemove, removeWarning, history, extra }: {
  /** Null for a new document. */
  existing: DocumentFields | null;
  onSave: (v: DocumentFields) => Promise<unknown>;
  onRemove?: () => Promise<unknown>;
  removeWarning: string;
  /** Shown between saving and the activity log. */
  extra?: ReactNode;
  /** Lines of the activity log, newest first. */
  history: Array<{ id: number; at: string | number; text: string }>;
}) {
  const t = useTheme();
  const [removing, setRemoving] = useState(false);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [tags, setTags] = useState('');
  const [content, setContent] = useState('');
  const [sel, setSel] = useState<Sel>({ start: 0, end: 0 });
  const [preview, setPreview] = useState(false);

  useEffect(() => {
    const e = existing;
    if (!e) return;
    setTitle(e.title); setDescription(e.description); setTags(e.tags.join(', ')); setContent(e.content);
  }, [existing]);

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
    return { title: t2, description: description.trim(), content, tags: tags.split(',').map((s) => s.trim()).filter(Boolean) };
  };
  const save = () => { const v = build(); if (v) void onSave(v); };

  const fmt = (label: string, on: () => void, strong = false) => (
    <Pressable key={label} accessibilityRole="button" onPress={on}
      style={{ paddingHorizontal: 12, paddingVertical: 7, borderRadius: 7, borderWidth: 1, borderColor: t.border, backgroundColor: t.card }}>
      <Text style={{ color: t.fg, fontSize: 14, fontWeight: strong ? '800' : '400' }}>{label}</Text>
    </Pressable>
  );

  return (
      <ScrollView>
        <Field label="Title" value={title} onChangeText={setTitle} placeholder="Document title" />
        <Field label="Description" value={description} onChangeText={setDescription} placeholder="What this is about" multiline />
        <Field label="Tags (comma-separated)" value={tags} onChangeText={setTags} placeholder="roadmap, governance" />

        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <SectionTitle>Body</SectionTitle>
          <View style={{ paddingTop: 16 }}><Button label={preview ? 'Back to writing' : 'Preview'} kind="secondary" onPress={() => setPreview((p) => !p)} /></View>
        </View>
        {preview ? null : <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 6, marginBottom: 14 }}>
          {fmt('B', () => wrap('**', '**'), true)}
          {fmt('I', () => wrap('_', '_'))}
          {fmt('code', () => wrap('`', '`'))}
          {fmt('link', () => wrap('[', '](https://)'))}
          {fmt('H1', () => prefix('# '), true)}
          {fmt('H2', () => prefix('## '), true)}
          {fmt('•', () => prefix('- '))}
          {fmt('1.', () => prefix('1. '))}
          {fmt('“', () => prefix('> '))}
        </View>}

        {preview ? (
          <View style={{ borderWidth: 1, borderColor: t.border, borderRadius: 12, padding: 14, minHeight: 200 }}>
            <Markdown text={content || 'Nothing written yet.'} />
          </View>
        ) : (
          <TextInput
            multiline value={content} onChangeText={setContent} selection={sel} onSelectionChange={(e) => setSel(e.nativeEvent.selection)}
            placeholder="Write in markdown…" placeholderTextColor={t.muted}
            style={{ minHeight: 240, textAlignVertical: 'top', color: t.fg, fontSize: 15, lineHeight: 22, borderWidth: 1, borderColor: t.border, borderRadius: 12, padding: 14, backgroundColor: t.card }}
          />
        )}

        <View style={{ marginTop: 16 }}>
          <Button label={existing ? 'Save changes' : 'Create document'} onPress={save} disabled={!title.trim() || preview} />
        </View>
        {extra}
        <DocumentHistory history={history} />
        {/* Last on the page, so that nobody hits it while saving. */}
        {existing && onRemove ? (
          <View style={{ marginTop: 32 }}>
            {removing ? (
              <>
                <Body>{removeWarning}</Body>
                <Actions even>
                  <Button label="Delete it" kind="danger" onPress={() => void onRemove()} />
                  <Button label="Keep it" kind="secondary" onPress={() => setRemoving(false)} />
                </Actions>
              </>
            ) : <Button label="Delete document" kind="link" onPress={() => setRemoving(true)} />}
          </View>
        ) : null}
      </ScrollView>
  );
}

export function DocumentHistory({ history }: { history: Array<{ id: number; at: string | number; text: string }> }) {
  const t = useTheme();
  if (!history.length) return null;
  return (
    <>
      <SectionTitle>Activity</SectionTitle>
      {history.map((e) => <Text key={e.id} style={{ color: t.muted, fontSize: 14, marginBottom: 6 }}>{new Date(e.at).toLocaleString()} · {e.text}</Text>)}
    </>
  );
}
