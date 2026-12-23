/**
 * The three top-level functions (D-11), as an icon bar: **Lobby · Connections · Profile**.
 * Above the bar sits a pull-down with the organizations and, in the app, the Personal Space.
 * With the Personal Space selected, the first tab is the Personal Space instead of a Lobby.
 */
import { useCallback, useState, type ReactNode } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import { useTheme } from './ui';
import { ConnectionsIcon, LobbyIcon, ProfileIcon } from './icons';
import { currentOrg } from './shell-client';
import { homeOf, PERSONAL_PLACE, placeFor } from './place';
import { IS_WEB, knownOrgs } from './session';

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
  const home = IS_WEB ? '/spaces' : homeOf(currentOrg.get());
  return (
    <View style={{ flexDirection: 'row', backgroundColor: t.bg, borderBottomWidth: 1, borderBottomColor: t.border }}>
      {TABS.map(({ key, label: name, href: path, Icon }) => {
        const on = key === active;
        const href = key === 'lobby' ? home : path;
        const label = href === '/personal' ? 'My Personal Space' : name;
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

/** The selected organization or Personal Space, above the icon bar, with a way to switch. */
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

  const place = placeFor(cur, orgs);
  // A linked browser belongs to one organization's site and holds no Personal Space.
  const choices = [
    ...orgs.map((o) => ({ key: o.url, name: o.orgName, detail: o.url })),
    ...(IS_WEB ? [] : [{ key: PERSONAL_PLACE, name: 'My Personal Space', detail: 'Yours, on this device' }]),
  ];
  const active = place.kind === 'org' ? place.org.url : place.kind === 'personal' ? PERSONAL_PLACE : null;
  const label = choices.find((c) => c.key === active)?.name ?? 'No Orgs Joined Yet';
  const canSwitch = choices.length > 0;

  const choose = (key: string) => {
    currentOrg.set(key);
    setCur(key);
    setOpen(false);
    router.replace(homeOf(key) as never);
  };

  return (
    <View style={{ backgroundColor: t.bg, borderBottomWidth: 1, borderBottomColor: t.border }}>
      <Pressable
        onPress={() => setOpen((v) => !v)}
        disabled={!canSwitch}
        accessibilityRole="button"
        accessibilityLabel={`${label}. Switch organization${IS_WEB ? '' : ' or open your Personal Space'}`}
        style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', paddingVertical: 10, paddingHorizontal: 16, opacity: pressed ? 0.6 : 1 })}
      >
        <Text style={{ color: active ? t.fg : t.muted, fontSize: 15, fontWeight: '700' }}>{label}</Text>
        {canSwitch ? <Text style={{ color: t.muted, fontSize: 12, marginLeft: 6 }}>{open ? '▲' : '▼'}</Text> : null}
      </Pressable>
      {open ? (
        <View style={{ borderTopWidth: 1, borderTopColor: t.border, paddingVertical: 4 }}>
          {choices.map((c) => (
            <Pressable key={c.key} onPress={() => choose(c.key)} accessibilityRole="button" accessibilityState={{ selected: active === c.key }} style={({ pressed }) => ({ paddingVertical: 10, paddingHorizontal: 16, borderTopWidth: c.key === PERSONAL_PLACE && orgs.length ? 1 : 0, borderTopColor: t.border, backgroundColor: active === c.key ? t.card : undefined, opacity: pressed ? 0.6 : 1 })}>
              <Text style={{ color: t.fg }}>{c.name}</Text>
              <Text style={{ color: t.muted, fontSize: 11 }}>{c.detail}</Text>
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
