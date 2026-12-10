/**
 * The three top-level functions (D-11), as an icon bar: **Lobby · Connections · Profile**.
 * Above the bar sits the active organization (switchable), or "Personal Space" when none.
 */
import { useCallback, useState, type ReactNode } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import { useTheme } from './ui';
import { ConnectionsIcon, LobbyIcon, ProfileIcon } from './icons';
import { currentOrg } from './shell-client';
import { knownOrgs, orgParam } from './session';

export type TopTab = 'lobby' | 'connections' | 'profile';

type Icon = (props: { color: string; size?: number }) => ReactNode;

const TABS: Array<{ key: TopTab; label: string; href: string; Icon: Icon }> = [
  { key: 'lobby', label: 'Lobby', href: '/spaces', Icon: LobbyIcon },
  { key: 'connections', label: 'Connections', href: '/connections', Icon: ConnectionsIcon },
  { key: 'profile', label: 'Profile', href: '/profile', Icon: ProfileIcon },
];

/** The icon bar. Icons only; the name is carried by the screen-reader label. */
export function TopTabs({ active }: { active: TopTab }) {
  const t = useTheme();
  const router = useRouter();
  return (
    <View style={{ flexDirection: 'row', backgroundColor: t.bg, borderBottomWidth: 1, borderBottomColor: t.border }}>
      {TABS.map(({ key, label, href, Icon }) => {
        const on = key === active;
        return (
          <Pressable
            key={key}
            onPress={() => { if (!on) router.replace(href as never); }}
            accessibilityRole="tab"
            accessibilityLabel={label}
            accessibilityState={{ selected: on }}
            style={({ pressed }) => ({
              flex: 1, alignItems: 'center', paddingVertical: 12, opacity: pressed ? 0.6 : 1,
              borderBottomWidth: 2, borderBottomColor: on ? t.accent : 'transparent',
            })}
          >
            <Icon color={on ? t.accent : t.muted} size={24} />
          </Pressable>
        );
      })}
    </View>
  );
}

/** The active organization, above the icon bar, with a way to switch. */
function OrgHeader() {
  const t = useTheme();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [orgs, setOrgs] = useState<Array<{ url: string; orgName: string }>>([]);
  const [cur, setCur] = useState<string | null>(null);

  useFocusEffect(useCallback(() => {
    void (async () => {
      try {
        const orgs = await knownOrgs();
        setOrgs(orgs.map((o) => ({ url: o.url, orgName: o.orgName })));
        setCur(currentOrg.get());
      } catch { setOrgs([]); setCur(null); }
    })();
  }, []));

  const active = cur ?? (orgs.length === 1 ? orgs[0].url : null);
  const label = active ? (orgs.find((o) => o.url === active)?.orgName ?? 'Organization') : 'Personal Space';

  const choose = (url: string | null) => {
    currentOrg.set(url);
    setOpen(false);
    router.replace('/spaces' as never);
  };

  return (
    <View style={{ backgroundColor: t.bg, borderBottomWidth: 1, borderBottomColor: t.border }}>
      <Pressable
        onPress={() => setOpen((v) => !v)}
        accessibilityRole="button"
        accessibilityLabel="Switch organization"
        style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', paddingVertical: 10, paddingHorizontal: 16, opacity: pressed ? 0.6 : 1 })}
      >
        <Text style={{ color: t.fg, fontSize: 15, fontWeight: '700' }}>{label}</Text>
        <Text style={{ color: t.muted, fontSize: 12, marginLeft: 6 }}>{open ? '▲' : '▼'}</Text>
      </Pressable>
      {open ? (
        <View style={{ borderTopWidth: 1, borderTopColor: t.border, paddingVertical: 4 }}>
          {orgs.length === 0 ? <Text style={{ color: t.muted, fontSize: 13, paddingHorizontal: 16, paddingVertical: 6 }}>No organizations connected yet.</Text> : null}
          {active ? (
            <Pressable
              onPress={() => { setOpen(false); router.push(`/org/${orgParam(active)}` as never); }}
              accessibilityRole="button"
              accessibilityLabel="Organization settings"
              style={({ pressed }) => ({ paddingVertical: 10, paddingHorizontal: 16, opacity: pressed ? 0.6 : 1 })}
            >
              <Text style={{ color: t.fg }}>Organization settings</Text>
              <Text style={{ color: t.muted, fontSize: 11 }}>{orgs.find((o) => o.url === active)?.orgName ?? active}</Text>
            </Pressable>
          ) : null}
          <Pressable onPress={() => choose(null)} accessibilityRole="button" style={({ pressed }) => ({ paddingVertical: 10, paddingHorizontal: 16, backgroundColor: active === null ? t.card : undefined, opacity: pressed ? 0.6 : 1 })}>
            <Text style={{ color: t.fg }}>Personal Space</Text>
          </Pressable>
          {orgs.map((o) => (
            <Pressable key={o.url} onPress={() => choose(o.url)} accessibilityRole="button" style={({ pressed }) => ({ paddingVertical: 10, paddingHorizontal: 16, backgroundColor: active === o.url ? t.card : undefined, opacity: pressed ? 0.6 : 1 })}>
              <Text style={{ color: t.fg }}>{o.orgName}</Text>
              <Text style={{ color: t.muted, fontSize: 11 }}>{o.url}</Text>
            </Pressable>
          ))}
        </View>
      ) : null}
    </View>
  );
}

/** A top-level screen: the org header + icon bar at the very top, its header beneath, then content. */
export function TabScreen({ active, title, children }: { active: TopTab; title: string; children: ReactNode }) {
  const t = useTheme();
  return (
    <View style={{ flex: 1, backgroundColor: t.bg }}>
      <View style={{ paddingTop: 58, backgroundColor: t.bg }}>
        <OrgHeader />
        <TopTabs active={active} />
      </View>
      <ScrollView contentContainerStyle={{ paddingHorizontal: 20, paddingTop: 20, paddingBottom: 56 }} keyboardShouldPersistTaps="handled">
        <Text accessibilityRole="header" style={{ fontSize: 28, fontWeight: '800', letterSpacing: -0.4, color: t.fg, marginBottom: 20 }}>{title}</Text>
        {children}
      </ScrollView>
    </View>
  );
}
