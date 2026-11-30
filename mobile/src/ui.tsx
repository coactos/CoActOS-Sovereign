/** Minimal shared UI for the Phase 3 identity screens (Phase 4 brings the full app shell). */
import type { ReactNode } from 'react';
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  type TextInputProps,
} from 'react-native';

const LIGHT = { bg: '#ffffff', card: '#f4f5f7', fg: '#1f2328', muted: '#59636e', border: '#d0d7de', accent: '#0969da', onAccent: '#ffffff', danger: '#cf222e', ok: '#1a7f37' };
/** Kept for a follow-up light/dark toggle; the UI is light for now. */
export const DARK = { bg: '#0d1117', card: '#161b22', fg: '#e6edf3', muted: '#9198a1', border: '#30363d', accent: '#4493f8', onAccent: '#0d1117', danger: '#f85149', ok: '#3fb950' };
export type Theme = typeof LIGHT;

export function useTheme(): Theme {
  // Light is the UI's mode. (A light/dark setting can come later; the palette above is ready.)
  return LIGHT;
}

export function Screen({ title, onBack, children }: { title?: string; onBack?: () => void; children: ReactNode }) {
  const t = useTheme();
  return (
    <ScrollView style={{ backgroundColor: t.bg }} contentContainerStyle={styles.screen} keyboardShouldPersistTaps="handled">
      {onBack ? (
        <Pressable onPress={onBack} accessibilityRole="button" hitSlop={12} style={{ marginBottom: 12 }}>
          <Text style={{ color: t.accent, fontSize: 16 }}>‹ Back</Text>
        </Pressable>
      ) : null}
      {title ? <Text style={[styles.title, { color: t.fg }]} accessibilityRole="header">{title}</Text> : null}
      {children}
    </ScrollView>
  );
}

export function Body({ children, muted, style }: { children: ReactNode; muted?: boolean; style?: object }) {
  const t = useTheme();
  return <Text style={[styles.body, { color: muted ? t.muted : t.fg }, style]}>{children}</Text>;
}

export function Card({ children }: { children: ReactNode }) {
  const t = useTheme();
  return <View style={[styles.card, { backgroundColor: t.card }]}>{children}</View>;
}

export function Button({ label, onPress, kind = 'primary', busy, disabled }: {
  label: string; onPress: () => void; kind?: 'primary' | 'secondary' | 'link'; busy?: boolean; disabled?: boolean;
}) {
  const t = useTheme();
  const off = disabled || busy;
  if (kind === 'link') {
    return (
      <Pressable onPress={onPress} disabled={off} accessibilityRole="button" hitSlop={8} style={{ paddingVertical: 8 }}>
        <Text style={{ color: t.accent, fontSize: 15, opacity: off ? 0.5 : 1 }}>{label}</Text>
      </Pressable>
    );
  }
  const primary = kind === 'primary';
  return (
    <Pressable
      onPress={onPress}
      disabled={off}
      accessibilityRole="button"
      accessibilityState={{ disabled: !!off, busy: !!busy }}
      style={({ pressed }) => [
        styles.button,
        { backgroundColor: primary ? t.accent : 'transparent', borderColor: t.accent, opacity: off ? 0.5 : pressed ? 0.8 : 1 },
      ]}
    >
      {busy ? <ActivityIndicator color={primary ? t.onAccent : t.accent} /> : (
        <Text style={{ color: primary ? t.onAccent : t.accent, fontWeight: '600', fontSize: 16 }}>{label}</Text>
      )}
    </Pressable>
  );
}

export function Field({ label, ...props }: TextInputProps & { label: string }) {
  const t = useTheme();
  return (
    <View style={{ marginBottom: 12 }}>
      <Text style={{ color: t.fg, fontWeight: '600', marginBottom: 4 }}>{label}</Text>
      <TextInput
        placeholderTextColor={t.muted}
        {...props}
        accessibilityLabel={label}
        style={[styles.input, { color: t.fg, borderColor: t.border, backgroundColor: t.bg }, props.multiline && { minHeight: 96, textAlignVertical: 'top' }]}
      />
    </View>
  );
}

export function ErrorText({ error }: { error: string | null }) {
  const t = useTheme();
  if (!error) return null;
  return <Text accessibilityRole="alert" style={{ color: t.danger, marginVertical: 8 }}>{error}</Text>;
}

export const shortDid = (did: string) => (did.length > 28 ? `${did.slice(0, 18)}…${did.slice(-6)}` : did);

export const styles = StyleSheet.create({
  screen: { paddingTop: 64, paddingHorizontal: 16, paddingBottom: 48 },
  title: { fontSize: 26, fontWeight: '700', marginBottom: 12 },
  body: { fontSize: 15, lineHeight: 22, marginBottom: 12 },
  card: { borderRadius: 12, padding: 16, marginBottom: 12 },
  button: { borderWidth: 1.5, borderRadius: 10, paddingVertical: 13, alignItems: 'center', marginTop: 8 },
  input: { borderWidth: 1, borderRadius: 8, paddingHorizontal: 12, paddingVertical: 10, fontSize: 16 },
});

export function Badge({ label, tone = 'muted' }: { label: string; tone?: 'muted' | 'accent' | 'ok' | 'danger' }) {
  const t = useTheme();
  const color = tone === 'accent' ? t.accent : tone === 'ok' ? t.ok : tone === 'danger' ? t.danger : t.muted;
  return (
    <Text style={{ color, borderColor: color, borderWidth: 1, borderRadius: 999, paddingHorizontal: 8, paddingVertical: 1, fontSize: 12, marginRight: 6, overflow: 'hidden' }}>
      {label}
    </Text>
  );
}

export function Segmented<T extends string>({ label, value, options, onChange }: {
  label: string; value: T; options: Array<[T, string]>; onChange: (v: T) => void;
}) {
  const t = useTheme();
  return (
    <View style={{ marginBottom: 12 }}>
      <Text style={{ color: t.fg, fontWeight: '600', marginBottom: 4 }}>{label}</Text>
      <View style={{ flexDirection: 'row', borderWidth: 1, borderColor: t.border, borderRadius: 8, overflow: 'hidden' }}>
        {options.map(([v, text]) => (
          <Pressable
            key={v}
            onPress={() => onChange(v)}
            accessibilityRole="button"
            accessibilityState={{ selected: v === value }}
            style={{ flex: 1, paddingVertical: 10, alignItems: 'center', backgroundColor: v === value ? t.accent : 'transparent' }}
          >
            <Text style={{ color: v === value ? t.onAccent : t.fg, fontWeight: v === value ? '600' : '400' }}>{text}</Text>
          </Pressable>
        ))}
      </View>
    </View>
  );
}

/** Tap-to-pick list of people (e.g. to add to a group or offer a role). */
export function PersonPicker({ people, onPick, emptyText }: {
  people: Array<{ did: string; displayName: string }>; onPick: (did: string) => void; emptyText: string;
}) {
  const t = useTheme();
  if (!people.length) return <Text style={{ color: t.muted, marginVertical: 8 }}>{emptyText}</Text>;
  return (
    <View style={{ borderWidth: 1, borderColor: t.border, borderRadius: 8, marginVertical: 8 }}>
      {people.map((p, i) => (
        <Pressable key={p.did} onPress={() => onPick(p.did)} accessibilityRole="button"
          style={{ padding: 12, borderTopWidth: i ? 0.5 : 0, borderColor: t.border }}>
          <Text style={{ color: t.accent }}>{p.displayName}</Text>
        </Pressable>
      ))}
    </View>
  );
}

export function SectionTitle({ children }: { children: ReactNode }) {
  const t = useTheme();
  return <Text style={{ color: t.fg, fontSize: 18, fontWeight: '600', marginTop: 16, marginBottom: 8 }}>{children}</Text>;
}

export function Checkbox({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  const t = useTheme();
  return (
    <Pressable onPress={() => onChange(!checked)} accessibilityRole="checkbox" accessibilityState={{ checked }}
      style={{ flexDirection: 'row', alignItems: 'center', paddingVertical: 8 }}>
      <View style={{ width: 22, height: 22, borderRadius: 5, borderWidth: 1.5, borderColor: checked ? t.accent : t.border,
        backgroundColor: checked ? t.accent : 'transparent', alignItems: 'center', justifyContent: 'center', marginRight: 10 }}>
        {checked ? <Text style={{ color: t.onAccent, fontSize: 14, fontWeight: '700' }}>✓</Text> : null}
      </View>
      <Text style={{ color: t.fg, fontSize: 15, flexShrink: 1 }}>{label}</Text>
    </Pressable>
  );
}

/** Light markdown for agreement texts: # and ## headings, - bullets, numbered lines, **bold**. */
export function Markdown({ text }: { text: string }) {
  const t = useTheme();
  const inline = (s: string, key: string) => s.split(/(\*\*[^*]+\*\*)/g).map((part, i) =>
    part.startsWith('**') && part.endsWith('**')
      ? <Text key={`${key}-${i}`} style={{ fontWeight: '700' }}>{part.slice(2, -2)}</Text>
      : part);
  return (
    <View>
      {text.split('\n').map((line, i) => {
        const key = String(i);
        if (!line.trim()) return <View key={key} style={{ height: 8 }} />;
        const h = /^(#{1,3})\s+(.*)$/.exec(line);
        if (h) {
          const size = h[1].length === 1 ? 20 : h[1].length === 2 ? 17 : 15;
          return <Text key={key} style={{ color: t.fg, fontSize: size, fontWeight: '700', marginTop: 6, marginBottom: 2 }}>{inline(h[2], key)}</Text>;
        }
        const b = /^\s*[-*]\s+(.*)$/.exec(line);
        if (b) return <Text key={key} style={{ color: t.fg, fontSize: 15, lineHeight: 22, paddingLeft: 12 }}>•  {inline(b[1], key)}</Text>;
        const n = /^\s*(\d+)\.\s+(.*)$/.exec(line);
        if (n) return <Text key={key} style={{ color: t.fg, fontSize: 15, lineHeight: 22, paddingLeft: 12 }}>{n[1]}.  {inline(n[2], key)}</Text>;
        return <Text key={key} style={{ color: t.fg, fontSize: 15, lineHeight: 22 }}>{inline(line, key)}</Text>;
      })}
    </View>
  );
}
