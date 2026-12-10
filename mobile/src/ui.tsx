/** Minimal shared UI for the Phase 3 identity screens (Phase 4 brings the full app shell). */
import type { ReactNode } from 'react';
import { ChevronLeftIcon, ChevronRightIcon } from './icons';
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

const LIGHT = { bg: '#f6f7f9', card: '#ffffff', fg: '#111318', muted: '#5f6b7a', border: '#e8e9ee', accent: '#4f46e5', onAccent: '#ffffff', danger: '#dc2626', ok: '#16a34a' };
/** Kept for a follow-up light/dark toggle; the UI is light for now. */
export const DARK = { bg: '#0d1117', card: '#161b22', fg: '#e6edf3', muted: '#8b949e', border: '#30363d', accent: '#818cf8', onAccent: '#ffffff', danger: '#f85149', ok: '#3fb950' };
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
        <Pressable onPress={onBack} accessibilityRole="button" hitSlop={12} style={{ flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start', marginBottom: 12 }}>
          <ChevronLeftIcon color={t.accent} size={20} />
          <Text style={{ color: t.accent, fontSize: 15, fontWeight: '600', marginLeft: 2 }}>Back</Text>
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
  return <View style={[styles.card, { backgroundColor: t.card, borderColor: t.border }]}>{children}</View>;
}

export function Button({ label, icon, onPress, kind = 'primary', busy, disabled }: {
  label: string; icon?: ReactNode; onPress: () => void; kind?: 'primary' | 'secondary' | 'ghost' | 'link'; busy?: boolean; disabled?: boolean;
}) {
  const t = useTheme();
  const off = disabled || busy;
  if (kind === 'ghost' || kind === 'link') {
    // A quiet, labelled chip: visibly tappable rather than a bare word-link.
    return (
      <Pressable onPress={onPress} disabled={off} accessibilityRole="button" accessibilityState={{ disabled: !!off }}
        style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start', paddingVertical: 10, paddingHorizontal: 16, borderWidth: 1, borderColor: t.border, borderRadius: 10, backgroundColor: t.card, marginVertical: 4, opacity: off ? 0.4 : pressed ? 0.7 : 1 })}>
        {icon ? <View style={{ marginRight: 6 }}>{icon}</View> : null}
        <Text style={{ color: t.fg, fontSize: 15, fontWeight: '500' }}>{label}</Text>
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
        { flexDirection: 'row', justifyContent: 'center', backgroundColor: primary ? t.accent : t.card, borderColor: primary ? t.accent : t.border, opacity: off ? 0.5 : pressed ? 0.8 : 1 },
      ]}
    >
      {busy ? <ActivityIndicator color={primary ? t.onAccent : t.accent} /> : (
        <>
          {icon ? <View style={{ marginRight: 8 }}>{icon}</View> : null}
          <Text style={{ color: primary ? t.onAccent : t.fg, fontWeight: '600', fontSize: 16 }}>{label}</Text>
        </>
      )}
    </Pressable>
  );
}

export function Field({ label, ...props }: TextInputProps & { label: string }) {
  const t = useTheme();
  return (
    <View style={{ marginBottom: 18 }}>
      <Text style={{ color: t.fg, fontWeight: '600', fontSize: 14, marginBottom: 6 }}>{label}</Text>
      <TextInput
        placeholderTextColor={t.muted}
        {...props}
        accessibilityLabel={label}
        style={[styles.input, { color: t.fg, borderColor: t.border, backgroundColor: t.card }, props.multiline && { minHeight: 96, textAlignVertical: 'top' }]}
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
  screen: { paddingTop: 64, paddingHorizontal: 20, paddingBottom: 56 },
  title: { fontSize: 28, fontWeight: '800', letterSpacing: -0.4, marginBottom: 20 },
  body: { fontSize: 15, lineHeight: 22, marginBottom: 16 },
  card: { borderRadius: 16, padding: 18, marginBottom: 14, borderWidth: 1, shadowColor: '#0b1020', shadowOpacity: 0.05, shadowRadius: 12, shadowOffset: { width: 0, height: 2 }, elevation: 1 },
  button: { borderWidth: 1, borderRadius: 12, paddingVertical: 12, paddingHorizontal: 20, alignItems: 'center', alignSelf: 'flex-start', marginTop: 12 },
  input: { borderWidth: 1, borderRadius: 12, paddingHorizontal: 14, paddingVertical: 12, fontSize: 16 },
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
  return <Text style={{ color: t.muted, fontSize: 13, fontWeight: '700', letterSpacing: 0.6, textTransform: 'uppercase', marginTop: 32, marginBottom: 14 }}>{children}</Text>;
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

/** A toggle row in a list: checkbox + label on the left, a short description on the right. */
export function ModuleRow({ label, description, checked, onChange }: {
  label: string; description?: string; checked: boolean; onChange: (v: boolean) => void;
}) {
  const t = useTheme();
  return (
    <Pressable onPress={() => onChange(!checked)} accessibilityRole="checkbox" accessibilityState={{ checked }}
      style={{ flexDirection: 'row', alignItems: 'center', paddingVertical: 13, borderBottomWidth: 0.5, borderBottomColor: t.border }}>
      <View style={{ flex: 1, flexDirection: 'row', alignItems: 'center', marginRight: 14 }}>
        <View style={{ width: 22, height: 22, borderRadius: 5, borderWidth: 1.5, borderColor: checked ? t.accent : t.border,
          backgroundColor: checked ? t.accent : 'transparent', alignItems: 'center', justifyContent: 'center', marginRight: 12 }}>
          {checked ? <Text style={{ color: t.onAccent, fontSize: 14, fontWeight: '700' }}>✓</Text> : null}
        </View>
        <Text style={{ color: t.fg, fontSize: 15, fontWeight: '600', flexShrink: 1 }}>{label}</Text>
      </View>
      {description ? <Text style={{ color: t.muted, fontSize: 12, lineHeight: 16, flex: 1, textAlign: 'right' }}>{description}</Text> : null}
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


/** Icon-only tappable button (chevrons, close, etc.), bordered so it reads as a button. */
export function IconButton({ icon, onPress, label, bordered = true }: {
  icon: ReactNode; onPress: () => void; label: string; bordered?: boolean;
}) {
  const t = useTheme();
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={label} hitSlop={8}
      style={({ pressed }) => ({ padding: 9, borderRadius: 10, borderWidth: bordered ? 1 : 0, borderColor: t.border, backgroundColor: t.card, opacity: pressed ? 0.6 : 1 })}>
      {icon}
    </Pressable>
  );
}

/** A full-width tappable list item: leading icon, title/subtitle, trailing affordance. */
export function Row({ icon, title, subtitle, onPress, trailing }: {
  icon?: ReactNode; title: string; subtitle?: string; onPress: () => void; trailing?: ReactNode;
}) {
  const t = useTheme();
  return (
    <Pressable onPress={onPress} accessibilityRole="button"
      style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', padding: 14, borderWidth: 1, borderColor: t.border, borderRadius: 12, backgroundColor: t.card, marginBottom: 10, opacity: pressed ? 0.7 : 1 })}>
      {icon ? <View style={{ marginRight: 12 }}>{icon}</View> : null}
      <View style={{ flex: 1 }}>
        <Text style={{ color: t.fg, fontSize: 16, fontWeight: '600' }}>{title}</Text>
        {subtitle ? <Text style={{ color: t.muted, fontSize: 12, marginTop: 2 }}>{subtitle}</Text> : null}
      </View>
      {trailing ?? <ChevronRightIcon color={t.muted} size={20} />}
    </Pressable>
  );
}

/** An intentional empty state: centered icon + title + hint. */
export function EmptyState({ icon, title, hint }: { icon?: ReactNode; title: string; hint?: string }) {
  const t = useTheme();
  return (
    <View style={{ alignItems: 'center', paddingVertical: 28, paddingHorizontal: 16 }}>
      {icon ? <View style={{ marginBottom: 10, opacity: 0.55 }}>{icon}</View> : null}
      <Text style={{ color: t.fg, fontSize: 15, fontWeight: '600', textAlign: 'center' }}>{title}</Text>
      {hint ? <Text style={{ color: t.muted, fontSize: 13, marginTop: 4, textAlign: 'center' }}>{hint}</Text> : null}
    </View>
  );
}
