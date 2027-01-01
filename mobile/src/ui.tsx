/** The parts every screen is made of. Colours and sizes come from theme.ts. */
import { Children, cloneElement, createContext, Fragment, isValidElement, useContext, useState, type ReactElement, type ReactNode, type Ref } from 'react';
import {
  ActivityIndicator, Pressable, ScrollView, Text, TextInput, View,
  type TextInputProps,
} from 'react-native';
import { Avatar } from './avatar';
import * as Clipboard from 'expo-clipboard';
import { Bell } from './bell';
import { ChevronLeftIcon, ChevronRightIcon, InfoIcon, LinkIcon, PlusIcon } from './icons';
import { LobbyButton } from './lobby-button';
import { OrgStrip } from './org-strip';
import { CONTROL, HEADING, MONO, PAGE_WIDTH, edge, useTheme, WIDE_PAGE } from './theme';

export { useTheme, type Theme } from './theme';

// ── page ────────────────────────────────────────────────────────────────────

const page = (wide?: boolean) => ({ width: '100%', maxWidth: wide ? WIDE_PAGE : PAGE_WIDTH, alignSelf: 'center', paddingHorizontal: 20 } as const);

/** The bar at the top of every page: the way back (or what the page puts there) on the left, notifications on the right. */
export function TopBar({ children, wide, below }: { children?: ReactNode; wide?: boolean; below?: ReactNode }) {
  const t = useTheme();
  return (
    <View style={{ backgroundColor: t.card, borderBottomWidth: 1, borderBottomColor: t.border, paddingTop: edge('top'), zIndex: 10 }}>
      <View style={[page(wide), { minHeight: 52, paddingHorizontal: 12, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }]}>
        <View style={{ flex: 1, flexDirection: 'row', alignItems: 'center' }}>{children}</View>
        <Bell />
      </View>
      {below}
    </View>
  );
}

/** `about` is opened with an information icon next to the title; `action` stands at the end of its line. */
export function PageTitle({ children, about, action }: { children: string; about?: ReactNode; action?: ReactNode }) {
  const t = useTheme();
  const [open, setOpen] = useState(false);
  return (
    <>
      <View style={{ flexDirection: 'row', alignItems: 'center', marginBottom: 14 }}>
        <Text accessibilityRole="header" style={{ flexShrink: 1, color: t.deep, fontFamily: HEADING, fontSize: 28, lineHeight: 34, fontWeight: '800', letterSpacing: -0.4 }}>{children}</Text>
        {about ? <IconButton label={`About ${children}`} bordered={false} icon={<InfoIcon color={t.accent} size={21} />} onPress={() => setOpen(!open)} /> : null}
        {action ? <><View style={{ flex: 1 }} />{action}</> : null}
      </View>
      {about && open ? <View style={{ backgroundColor: t.tint, borderRadius: 18, padding: 18, paddingBottom: 6, marginBottom: 12 }}>{withActions(about)}</View> : null}
    </>
  );
}

/**
 * A page. `wide` is for boards; `footer` stays at the bottom (a message box);
 * `scroller` lets the page scroll itself. Inside an organization its name is at the top;
 * `orgName` says it for a page that belongs to one from outside.
 */
export function Screen({ title, about, orgName, onBack, children, wide, footer, scroller, onContentSizeChange }: {
  title?: string; /** Opened with an information icon next to the title. */ about?: ReactNode; orgName?: string | null; onBack?: () => void; children: ReactNode; wide?: boolean; footer?: ReactNode;
  scroller?: Ref<ScrollView>; onContentSizeChange?: () => void;
}) {
  const t = useTheme();
  return (
    <View style={{ flex: 1, backgroundColor: t.bg }}>
      <TopBar wide={wide} below={<OrgStrip name={orgName} style={page(wide)} />}>
        {onBack ? (<>
          <Pressable onPress={onBack} accessibilityRole="button" hitSlop={8} style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', height: CONTROL, paddingHorizontal: 6, opacity: pressed ? 0.6 : 1 })}>
            <ChevronLeftIcon color={t.accent} size={22} />
            <Text style={{ color: t.accent, fontSize: 16, fontWeight: '600', marginLeft: 2 }}>Back</Text>
          </Pressable>
          <LobbyButton />
        </>) : <Text style={{ color: t.deep, fontFamily: HEADING, fontSize: 18, fontWeight: '700', marginLeft: 8 }}>CoActOS</Text>}
      </TopBar>
      <ScrollView ref={scroller} onContentSizeChange={onContentSizeChange} contentContainerStyle={[page(wide), { paddingTop: 22, paddingBottom: footer ? 16 : 56 }]} keyboardShouldPersistTaps="handled">
        {title ? <PageTitle about={about}>{title}</PageTitle> : null}
        {withActions(children)}
      </ScrollView>
      {footer ? <View style={{ backgroundColor: t.card, borderTopWidth: 1, borderTopColor: t.border }}><View style={[page(wide), { paddingTop: 10, paddingBottom: edge('bottom', { least: 14 }) }]}>{footer}</View></View> : null}
    </View>
  );
}

export function SectionTitle({ children }: { children: ReactNode }) {
  const t = useTheme();
  return <Text accessibilityRole="header" style={{ color: t.deep, fontFamily: HEADING, fontSize: 19, lineHeight: 25, fontWeight: '700', marginTop: 26, marginBottom: 10 }}>{children}</Text>;
}

/** A section that opens and closes; `preview` stands in for it while it is closed. */
export function Fold({ title, preview, children }: { title: string; preview?: ReactNode; children: ReactNode }) {
  const t = useTheme();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Pressable onPress={() => setOpen(!open)} accessibilityRole="button" aria-expanded={open}
        style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: CONTROL, marginTop: 18, marginBottom: 2, opacity: pressed ? 0.6 : 1 })}>
        <Text style={{ flexShrink: 1, color: t.deep, fontFamily: HEADING, fontSize: 19, lineHeight: 25, fontWeight: '700' }}>{title}</Text>
        <View style={{ transform: [{ rotate: open ? '-90deg' : '90deg' }] }}><ChevronRightIcon color={t.accent} size={22} /></View>
      </Pressable>
      {open ? withActions(children) : preview}
    </>
  );
}

/**
 * One line that opens into a list: what it is, how many there are, an explanation behind the information
 * icon and a way to add one. Its content is made only while it is open.
 */
export function ListSection({ icon, title, summary, about, addLabel, onAdd, children }: {
  icon: ReactNode; title: string; summary: string; about: string; addLabel?: string; onAdd?: () => void; children: ReactNode;
}) {
  const t = useTheme();
  const [open, setOpen] = useState(false);
  const [info, setInfo] = useState(false);
  return (
    <Card flush>
      <View>
        {/* The whole line opens it; the small buttons lie on top. */}
        <Pressable onPress={() => setOpen(!open)} accessibilityRole="button" aria-expanded={open} accessibilityLabel={`${title}, ${summary}`}
          style={({ pressed }) => ({ position: 'absolute', top: 0, bottom: 0, left: 0, right: 0, backgroundColor: pressed ? t.tint : 'transparent' })} />
        <View pointerEvents="box-none" style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 68, paddingLeft: 16, paddingRight: 10, paddingVertical: 8 }}>
          <View pointerEvents="none">{icon}</View>
          <View pointerEvents="box-none" style={{ flex: 1 }}>
            <View pointerEvents="box-none" style={{ flexDirection: 'row', alignItems: 'center' }}>
              <View pointerEvents="none" style={{ flexShrink: 1 }}><CardTitle>{title}</CardTitle></View>
              <IconButton label={`About ${title}`} bordered={false} icon={<InfoIcon color={t.muted} size={18} />} onPress={() => setInfo(!info)} />
            </View>
            <View pointerEvents="none"><Text style={{ color: t.muted, fontSize: 14, lineHeight: 19, marginTop: -4 }}>{summary}</Text></View>
          </View>
          {onAdd ? <IconButton label={addLabel ?? `Add to ${title}`} bordered={false} icon={<PlusIcon color={t.accent} size={22} />} onPress={onAdd} /> : null}
          <View pointerEvents="none" style={{ transform: [{ rotate: open ? '-90deg' : '90deg' }] }}><ChevronRightIcon color={t.deep} size={22} /></View>
        </View>
      </View>
      {info ? <View style={{ backgroundColor: t.tint, paddingHorizontal: 16, paddingTop: 12 }}><Body>{about}</Body></View> : null}
      {open ? children : null}
    </Card>
  );
}

/** One thing in a `ListSection`. */
export function SectionRow({ title, subtitle, onPress, badge }: { title: string; subtitle?: string; onPress: () => void; badge?: ReactNode }) {
  const t = useTheme();
  return (
    <Pressable onPress={onPress} accessibilityRole="button"
      style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 60, paddingHorizontal: 16, paddingVertical: 9, borderTopWidth: 1, borderTopColor: t.border, backgroundColor: pressed ? t.tint : 'transparent' })}>
      <View style={{ flex: 1 }}>
        <Text style={{ color: t.fg, fontSize: 16, lineHeight: 22, fontWeight: '600' }}>{title}</Text>
        {subtitle ? <Text style={{ color: t.muted, fontSize: 14, lineHeight: 19 }}>{subtitle}</Text> : null}
      </View>
      {badge}
      <ChevronRightIcon color={t.muted} size={18} />
    </Pressable>
  );
}

/** Anything else in a `ListSection`, with room around it. */
export function SectionPart({ children }: { children: ReactNode }) {
  const t = useTheme();
  return <View style={{ borderTopWidth: 1, borderTopColor: t.border, paddingHorizontal: 16, paddingTop: 12 }}>{withActions(children)}</View>;
}

/** A small heading between two kinds of things in one `ListSection`. */
export function SectionLabel({ children }: { children: string }) {
  const t = useTheme();
  return <Text accessibilityRole="header" style={{ color: t.muted, fontSize: 14, fontWeight: '700', borderTopWidth: 1, borderTopColor: t.border, paddingHorizontal: 16, paddingTop: 12, paddingBottom: 6 }}>{children}</Text>;
}

const FEW = 3;
/** The first few, and the rest when asked for. `things` names them: "documents". */
export function ShortList<T>({ items, things, render }: { items: readonly T[]; things: string; render: (item: T) => ReactNode }) {
  const t = useTheme();
  const [all, setAll] = useState(false);
  // A button that would bring only one more takes as much room as that one.
  const long = items.length > FEW + 1;
  return (
    <>
      {(long && !all ? items.slice(0, FEW) : items).map(render)}
      {long ? (
        <Pressable onPress={() => setAll(!all)} accessibilityRole="button"
          style={({ pressed }) => ({ minHeight: CONTROL + 2, alignItems: 'center', justifyContent: 'center', borderTopWidth: 1, borderTopColor: t.border, backgroundColor: pressed ? t.tint : 'transparent' })}>
          <Text style={{ color: t.accent, fontSize: 15, fontWeight: '700' }}>{all ? 'Show fewer' : `Show all ${items.length} ${things}`}</Text>
        </Pressable>
      ) : null}
    </>
  );
}

/** The title of a card. */
export function CardTitle({ children }: { children: ReactNode }) {
  const t = useTheme();
  return <Text style={{ color: t.fg, fontSize: 17, lineHeight: 23, fontWeight: '700' }}>{children}</Text>;
}

/** Supporting words: a date, who did it, where it belongs. */
export function Note({ children, tone = 'muted' }: { children: ReactNode; tone?: 'muted' | 'ok' | 'danger' }) {
  const t = useTheme();
  return <Text style={{ color: tone === 'ok' ? t.ok : tone === 'danger' ? t.danger : t.muted, fontSize: 14, lineHeight: 20, marginTop: 2 }}>{children}</Text>;
}

export function Body({ children, muted, style }: { children: ReactNode; muted?: boolean; style?: object }) {
  const t = useTheme();
  return <Text style={[{ color: muted ? t.muted : t.fg, fontSize: 16, lineHeight: 23, marginBottom: 12 }, style]}>{children}</Text>;
}

/** `flush` leaves the edges to the content (a list of rows); `strong` is for the one thing to look at. */
export function Card({ children, flush, strong }: { children: ReactNode; flush?: boolean; strong?: boolean }) {
  const t = useTheme();
  return (
    <View style={{ backgroundColor: t.card, borderRadius: 18, borderWidth: strong ? 2 : 1, borderColor: strong ? t.accent : t.border, padding: flush ? 0 : 18, marginBottom: 12, overflow: flush ? 'hidden' : 'visible' }}>
      {flush ? children : withActions(children)}
    </View>
  );
}

export function ErrorText({ error }: { error: string | null }) {
  const t = useTheme();
  if (!error) return null;
  return <Text accessibilityRole="alert" style={{ color: t.danger, backgroundColor: t.dangerTint, borderRadius: 12, overflow: 'hidden', paddingHorizontal: 14, paddingVertical: 10, fontSize: 15, lineHeight: 21, marginVertical: 8 }}>{error}</Text>;
}

/** An intentional empty state: centered icon + title + hint. */
export function EmptyState({ icon, title, hint }: { icon?: ReactNode; title: string; hint?: string }) {
  const t = useTheme();
  return (
    <View style={{ alignItems: 'center', paddingVertical: 28, paddingHorizontal: 16, borderRadius: 18, borderWidth: 1, borderStyle: 'dashed', borderColor: t.border, marginBottom: 12 }}>
      {icon ? <View style={{ marginBottom: 10 }}>{icon}</View> : null}
      <Text style={{ color: t.fg, fontSize: 16, fontWeight: '600', textAlign: 'center' }}>{title}</Text>
      {hint ? <Text style={{ color: t.muted, fontSize: 14, lineHeight: 20, marginTop: 4, textAlign: 'center' }}>{hint}</Text> : null}
    </View>
  );
}

// ── buttons ─────────────────────────────────────────────────────────────────

/** True inside `Actions`, which does the spacing there. Anywhere else a button brings its own, so none ever touches its neighbour. */
const InActions = createContext(false);
const ROOM = 10;

/** Buttons that belong together: side by side, wrapping onto the next line when there is no room. */
export function Actions({ children, even }: { children: ReactNode; /** All as wide as each other, filling the line. */ even?: boolean }) {
  if (even) {
    return (
      <InActions.Provider value>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginVertical: ROOM }}>
        {Children.toArray(children).map((c, i) => <View key={i} style={{ flexGrow: 1, flexBasis: 140 }}>{isButton(c) ? cloneElement(c as ReactElement<{ full?: boolean }>, { full: true }) : c}</View>)}
      </View>
      </InActions.Provider>
    );
  }
  return <InActions.Provider value><View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8, marginVertical: ROOM }}>{children}</View></InActions.Provider>;
}

const isButton = (c: ReactNode): c is ReactElement => isValidElement(c) && (c.type === Button || c.type === ConfirmButton);

/** Takes conditional groups (`<>…</>`) and rows of buttons apart, so what is next to each other on screen is next to each other here. */
function flat(children: ReactNode, prefix = ''): ReactNode[] {
  return Children.toArray(children).flatMap((c): ReactNode[] => {
    if (!isValidElement(c)) return [c];
    const key = `${prefix}${c.key ?? ''}`;
    return c.type === Fragment || (c.type === Actions && !(c.props as { even?: boolean }).even) ? flat((c as ReactElement<{ children?: ReactNode }>).props.children, key) : [cloneElement(c, { key })];
  });
}

/** Neighbouring buttons become one row, on every page and card, without each screen arranging them. */
export function withActions(children: ReactNode): ReactNode[] {
  const out: ReactNode[] = [];
  let row: ReactElement[] = [];
  const close = () => { if (row.length) out.push(<Actions key={`actions${row[0].key}`}>{row}</Actions>); row = []; };
  for (const c of flat(children)) {
    if (isButton(c)) row.push(c);
    else { close(); out.push(c); }
  }
  close();
  return out;
}

/** One size everywhere. `primary` is the thing to do here, `secondary` another way, `link`/`ghost` the quiet ones, `danger` cannot be undone. */
export function Button({ label, icon, onPress, kind = 'primary', busy, disabled, full }: {
  label: string; icon?: ReactNode; onPress: () => void; kind?: 'primary' | 'secondary' | 'ghost' | 'link' | 'danger'; busy?: boolean; disabled?: boolean;
  /** As wide as what it is in. */ full?: boolean;
}) {
  const t = useTheme();
  const off = disabled || busy;
  const spaced = useContext(InActions);
  const look = {
    primary: { bg: t.accent, line: t.accent, text: t.onAccent },
    secondary: { bg: t.card, line: t.accent, text: t.accent },
    ghost: { bg: t.tint, line: t.tint, text: t.deep },
    link: { bg: t.tint, line: t.tint, text: t.deep },
    danger: { bg: t.dangerTint, line: t.dangerTint, text: t.danger },
  }[kind];
  return (
    <Pressable
      onPress={onPress}
      disabled={off}
      accessibilityRole="button"
      aria-disabled={!!off} aria-busy={!!busy}
      style={({ pressed }) => ({
        flexDirection: 'row', alignItems: 'center', justifyContent: 'center', alignSelf: full ? 'stretch' : 'flex-start', maxWidth: '100%', minHeight: CONTROL, minWidth: CONTROL, marginVertical: spaced ? 0 : ROOM,
        paddingHorizontal: 16, paddingVertical: 8, borderRadius: CONTROL / 2, borderWidth: 1.5, backgroundColor: look.bg, borderColor: look.line, opacity: off ? 0.45 : pressed ? 0.75 : 1,
      })}
    >
      {busy ? <ActivityIndicator color={look.text} /> : (
        <>
          {icon ? <View style={{ marginRight: 8 }}>{icon}</View> : null}
          <Text style={{ color: look.text, fontWeight: '600', fontSize: 15, lineHeight: 20, flexShrink: 1, textAlign: 'center' }}>{label}</Text>
        </>
      )}
    </Pressable>
  );
}

/** A button for what affects others or is hard to put back: the first press asks, with `question`, and only `yes` does it. */
export function ConfirmButton({ label, question, yes, no = 'Cancel', onConfirm, kind = 'link', harmless, busy, disabled, full }: {
  label: string; question: string; /** The button that does it, named after what it does. */ yes: string; no?: string; onConfirm: () => void;
  kind?: 'secondary' | 'ghost' | 'link' | 'danger'; /** Nothing is taken away, so `yes` is not red. */ harmless?: boolean; busy?: boolean; disabled?: boolean; full?: boolean;
}) {
  const t = useTheme();
  const [asking, setAsking] = useState(false);
  if (!asking) return <Button label={label} kind={kind} busy={busy} disabled={disabled} full={full} onPress={() => setAsking(true)} />;
  return (
    <View style={{ width: '100%', borderRadius: 14, borderWidth: 1, borderColor: t.border, backgroundColor: t.card, paddingHorizontal: 14, paddingTop: 12, paddingBottom: 4, marginVertical: 4 }}>
      <Text accessibilityRole="alert" style={{ color: t.fg, fontSize: 16, lineHeight: 23 }}>{question}</Text>
      <Actions>
        <Button label={yes} kind={harmless ? 'primary' : 'danger'} busy={busy} onPress={() => { setAsking(false); onConfirm(); }} />
        <Button label={no} kind="secondary" onPress={() => setAsking(false)} />
      </Actions>
    </View>
  );
}

/** Icon-only tappable button (chevrons, close, etc.). */
export function IconButton({ icon, onPress, label, bordered = true, disabled }: {
  icon: ReactNode; onPress: () => void; label: string; bordered?: boolean; disabled?: boolean;
}) {
  const t = useTheme();
  const size = bordered ? CONTROL : 36;
  return (
    <Pressable onPress={onPress} disabled={disabled} accessibilityRole="button" accessibilityLabel={label} aria-disabled={!!disabled} hitSlop={4}
      style={({ pressed }) => ({ width: size, height: size, alignItems: 'center', justifyContent: 'center', borderRadius: size / 2, backgroundColor: bordered ? t.tint : 'transparent', opacity: disabled ? 0.3 : pressed ? 0.6 : 1 })}>
      {icon}
    </Pressable>
  );
}

// ── forms ───────────────────────────────────────────────────────────────────

const labelStyle = (color: string) => ({ color, fontWeight: '600', fontSize: 15, marginBottom: 6 } as const);

export function Field({ label, hint, ...props }: TextInputProps & { label: string; hint?: string }) {
  const t = useTheme();
  return (
    <View style={{ marginBottom: 16 }}>
      {label ? <Text style={labelStyle(t.fg)}>{label}</Text> : null}
      <TextInput
        placeholderTextColor={t.muted}
        {...props}
        accessibilityLabel={label || props.placeholder}
        style={[{ borderWidth: 1, borderRadius: 14, paddingHorizontal: 14, paddingVertical: 11, minHeight: CONTROL + 4, fontSize: 16, color: t.fg, borderColor: t.line, backgroundColor: t.card }, props.multiline && { minHeight: 96, textAlignVertical: 'top' }]}
      />
      {hint ? <Text style={{ color: t.muted, fontSize: 14, marginTop: 5 }}>{hint}</Text> : null}
    </View>
  );
}

/** Pick one of a few. They wrap, so long names and many choices still fit a phone. */
export function Segmented<T extends string>({ label, hideLabel, value, options, onChange }: {
  label: string; hideLabel?: boolean; value: T; options: Array<[T, string]>; onChange: (v: T) => void;
}) {
  const t = useTheme();
  return (
    <View style={{ marginBottom: 16 }}>
      {hideLabel ? null : <Text style={labelStyle(t.fg)}>{label}</Text>}
      <View accessibilityRole="radiogroup" accessibilityLabel={label} style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        {options.map(([v, text]) => {
          const on = v === value;
          return (
            <Pressable key={v} onPress={() => onChange(v)} accessibilityRole="radio" aria-checked={on}
              style={({ pressed }) => ({ minHeight: 40, justifyContent: 'center', paddingHorizontal: 16, borderRadius: 20, borderWidth: 1, borderColor: on ? t.accent : t.border, backgroundColor: on ? t.accent : t.card, opacity: pressed ? 0.7 : 1 })}>
              <Text style={{ color: on ? t.onAccent : t.fg, fontSize: 15, fontWeight: on ? '600' : '500' }}>{text}</Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

function Tick({ checked }: { checked: boolean }) {
  const t = useTheme();
  return (
    <View style={{ width: 24, height: 24, borderRadius: 7, borderWidth: 1.5, borderColor: checked ? t.accent : t.line, backgroundColor: checked ? t.accent : t.card, alignItems: 'center', justifyContent: 'center' }}>
      {checked ? <Text style={{ color: t.onAccent, fontSize: 15, lineHeight: 18, fontWeight: '700' }}>✓</Text> : null}
    </View>
  );
}

export function Checkbox({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  const t = useTheme();
  return (
    <Pressable onPress={() => onChange(!checked)} accessibilityRole="checkbox" aria-checked={checked}
      style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: CONTROL, paddingVertical: 6 }}>
      <Tick checked={checked} />
      <Text style={{ color: t.fg, fontSize: 16, lineHeight: 22, flexShrink: 1 }}>{label}</Text>
    </Pressable>
  );
}

/** Something to switch on or off, with a line about what it is. */
export function ModuleRow({ label, description, checked, onChange }: {
  label: string; description?: string; checked: boolean; onChange: (v: boolean) => void;
}) {
  const t = useTheme();
  return (
    <Pressable onPress={() => onChange(!checked)} accessibilityRole="checkbox" aria-checked={checked}
      style={{ flexDirection: 'row', alignItems: 'center', gap: 14, paddingVertical: 11, borderBottomWidth: 1, borderBottomColor: t.border }}>
      <Tick checked={checked} />
      <View style={{ flex: 1 }}>
        <Text style={{ color: t.fg, fontSize: 16, fontWeight: '600' }}>{label}</Text>
        {description ? <Text style={{ color: t.muted, fontSize: 14, lineHeight: 19 }}>{description}</Text> : null}
      </View>
    </Pressable>
  );
}

/** Tap-to-pick list of people (e.g. to add to a group or offer a role). */
export function PersonPicker({ people, onPick, emptyText }: {
  people: Array<{ did: string; displayName: string; agent?: unknown }>; onPick: (did: string) => void; emptyText: string;
}) {
  const t = useTheme();
  if (!people.length) return <Text style={{ color: t.muted, fontSize: 15, marginVertical: 8 }}>{emptyText}</Text>;
  return (
    <View style={{ borderWidth: 1, borderColor: t.border, borderRadius: 18, backgroundColor: t.card, overflow: 'hidden', marginVertical: 8 }}>
      {people.map((p, i) => (
        <Pressable key={p.did} onPress={() => onPick(p.did)} accessibilityRole="button"
          style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 14, paddingVertical: 10, borderTopWidth: i ? 1 : 0, borderColor: t.border, backgroundColor: pressed ? t.tint : 'transparent' })}>
          <Avatar did={p.did} name={p.displayName} size={34} still />
          <Text style={{ color: t.fg, fontSize: 16, fontWeight: '500', flexShrink: 1 }}>{p.displayName}</Text>
          {p.agent ? <Badge label="AI agent" tone="accent" /> : null}
        </Pressable>
      ))}
    </View>
  );
}

// ── lists ───────────────────────────────────────────────────────────────────

export function Badge({ label, tone = 'muted' }: { label: string; tone?: 'muted' | 'accent' | 'ok' | 'danger' | 'warm' }) {
  const t = useTheme();
  const [color, bg] = { muted: [t.muted, t.bubble], accent: [t.accent, t.tint], ok: [t.ok, t.okTint], danger: [t.danger, t.dangerTint], warm: [t.warm, t.warmTint] }[tone];
  return (
    <Text style={{ color, backgroundColor: bg, borderRadius: 999, paddingHorizontal: 10, paddingVertical: 3, fontSize: 13, lineHeight: 18, fontWeight: '600', marginRight: 6, marginVertical: 2, overflow: 'hidden' }}>
      {label}
    </Text>
  );
}

/** Something in a list that opens its own page, with whatever it needs to show. */
export function ListItem({ children, onPress, dim }: { children: ReactNode; onPress: () => void; dim?: boolean }) {
  const t = useTheme();
  return (
    <Pressable onPress={onPress} accessibilityRole="button"
      style={({ pressed }) => ({ alignItems: 'flex-start', borderWidth: 1, borderColor: t.border, borderRadius: 18, paddingHorizontal: 16, paddingVertical: 13, marginBottom: 10, backgroundColor: pressed ? t.tint : t.card, opacity: dim ? 0.65 : 1 })}>
      {children}
    </Pressable>
  );
}

/** A full-width tappable list item: leading icon, title/subtitle, trailing affordance. */
export function Row({ icon, title, subtitle, onPress, trailing, strong }: {
  icon?: ReactNode; title: string; subtitle?: string; onPress?: () => void; trailing?: ReactNode; strong?: boolean;
}) {
  const t = useTheme();
  return (
    <Pressable onPress={onPress} disabled={!onPress} accessibilityRole={onPress ? 'button' : undefined}
      style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 64, paddingHorizontal: 16, paddingVertical: 11, borderWidth: 1, borderColor: t.border, borderRadius: 18, backgroundColor: pressed ? t.tint : t.card, marginBottom: 10 })}>
      {icon ? <IconDisc>{icon}</IconDisc> : null}
      <View style={{ flex: 1 }}>
        <Text style={{ color: t.fg, fontSize: 16, lineHeight: 22, fontWeight: strong ? '800' : '600' }}>{title}</Text>
        {subtitle ? <Text style={{ color: t.muted, fontSize: 14, lineHeight: 19 }}>{subtitle}</Text> : null}
      </View>
      {trailing ?? (onPress ? <ChevronRightIcon color={t.muted} size={20} /> : null)}
    </Pressable>
  );
}

function IconDisc({ children }: { children: ReactNode }) {
  const t = useTheme();
  return <View style={{ width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center', backgroundColor: t.tint }}>{children}</View>;
}

/** The functions of a Space or organization, as an even grid. */
export function Tiles({ items }: { items: Array<{ key: string; label: string; icon: (p: { color: string; size?: number }) => ReactNode; onPress: () => void; /** How many new things wait there. */ news?: number }> }) {
  const t = useTheme();
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
      {items.map(({ key, label, icon: Icon, onPress, news }) => (
        <Pressable key={key} accessibilityRole="button" accessibilityLabel={news ? `${label}, ${news} new` : label} onPress={onPress}
          style={({ pressed }) => ({ width: '31%', minWidth: 98, maxWidth: 132, minHeight: 104, alignItems: 'center', justifyContent: 'center', gap: 8, paddingVertical: 12, paddingHorizontal: 6, borderWidth: 1, borderColor: t.border, borderRadius: 18, backgroundColor: pressed ? t.tint : t.card })}>
          <IconDisc><Icon color={t.accent} size={22} /></IconDisc>
          <Text style={{ color: t.fg, fontSize: 14, lineHeight: 18, fontWeight: '600', textAlign: 'center' }}>{label}</Text>
          {news ? <View style={{ position: 'absolute', top: 8, right: 8 }}><Badge label={news > 99 ? '99+' : String(news)} tone="accent" /></View> : null}
        </Pressable>
      ))}
    </View>
  );
}

/** Light markdown for agreement texts: # and ## headings, - bullets, numbered lines, **bold**. */
export function Markdown({ text }: { text: string }) {
  const t = useTheme();
  const line16 = { color: t.fg, fontSize: 16, lineHeight: 24 } as const;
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
          const size = h[1].length === 1 ? 21 : h[1].length === 2 ? 18 : 16;
          return <Text key={key} accessibilityRole="header" style={{ color: t.deep, fontFamily: HEADING, fontSize: size, fontWeight: '700', marginTop: 8, marginBottom: 3 }}>{inline(h[2], key)}</Text>;
        }
        const b = /^\s*[-*]\s+(.*)$/.exec(line);
        if (b) return <Text key={key} style={[line16, { paddingLeft: 12 }]}>•  {inline(b[1], key)}</Text>;
        const n = /^\s*(\d+)\.\s+(.*)$/.exec(line);
        if (n) return <Text key={key} style={[line16, { paddingLeft: 12 }]}>{n[1]}.  {inline(n[2], key)}</Text>;
        return <Text key={key} style={line16}>{inline(line, key)}</Text>;
      })}
    </View>
  );
}

/** A long identifier: short until asked for, and easy to copy. */
export function Identifier({ value }: { value: string }) {
  const t = useTheme();
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  return (
    <View>
      <Text selectable style={{ color: t.fg, fontFamily: MONO, fontSize: 14, lineHeight: 20, marginTop: 8, wordBreak: 'break-all' } as object}>{open ? value : shortDid(value)}</Text>
      <Actions even>
        <Button label={copied ? 'Copied' : 'Copy'} icon={<LinkIcon color={t.deep} size={16} />} kind="link" onPress={() => { void Clipboard.setStringAsync(value); setCopied(true); }} />
        <Button label={open ? 'Show less' : 'Show all of it'} kind="link" onPress={() => setOpen(!open)} />
      </Actions>
    </View>
  );
}

// ── words ───────────────────────────────────────────────────────────────────

export const shortDid = (did: string) => (did.length > 28 ? `${did.slice(0, 18)}…${did.slice(-6)}` : did);

/** When something happened, as people say it. */
export function ago(when: string, now = Date.now()): string {
  const d = new Date(when);
  const min = Math.floor((now - d.getTime()) / 60_000);
  if (min < 1) return 'Just now';
  if (min < 60) return `${min} min ago`;
  const time = d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  if (d.toDateString() === new Date(now).toDateString()) return `Today, ${time}`;
  if (d.toDateString() === new Date(now - 86_400_000).toDateString()) return `Yesterday, ${time}`;
  return `${d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', ...(d.getFullYear() === new Date(now).getFullYear() ? {} : { year: 'numeric' }) })}, ${time}`;
}

/** The same, inside a sentence. */
export const agoWithin = (when: string) => ago(when).replace(/^(Just|Today|Yesterday)/, (w) => w.toLowerCase());
