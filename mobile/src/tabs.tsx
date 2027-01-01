/**
 * The three top-level functions (D-11), as an icon bar: **Lobby · Connections · Profile**.
 * Above the bar sits a pull-down with the organizations and, in the app, the Personal Space.
 * With the Personal Space selected, the first tab is the Personal Space instead of a Lobby.
 */
import { useCallback, useState, type ReactNode } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import { TopBar, PageTitle, useTheme, withActions } from './ui';
import { CONTROL, HEADING, PAGE_WIDTH } from './theme';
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

/** The icon bar, each with its name. */
export function TopTabs({ active }: { active: TopTab }) {
  const t = useTheme();
  const router = useRouter();
  const home = IS_WEB ? '/spaces' : homeOf(currentOrg.get());
  return (
    <View style={{ backgroundColor: t.card, borderBottomWidth: 1, borderBottomColor: t.border }}>
      <View style={{ flexDirection: 'row', width: '100%', maxWidth: PAGE_WIDTH, alignSelf: 'center' }}>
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
            aria-selected={on}
            style={({ pressed }) => ({
              flex: 1, alignItems: 'center', gap: 3, paddingTop: 9, paddingBottom: 7, opacity: pressed ? 0.6 : 1,
              borderBottomWidth: 3, borderBottomColor: on ? t.accent : 'transparent',
            })}
          >
            <Icon color={on ? t.accent : t.muted} size={24} />
            <Text style={{ color: on ? t.accent : t.muted, fontSize: 13, fontWeight: '600' }}>{href === '/personal' ? 'Personal' : name}</Text>
          </Pressable>
        );
      })}
      </View>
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
    <>
      <TopBar>
        <Pressable
          onPress={() => setOpen((v) => !v)}
          disabled={!canSwitch}
          accessibilityRole="button"
          aria-expanded={open}
          accessibilityLabel={`${label}. Switch organization${IS_WEB ? '' : ' or open your Personal Space'}`}
          style={({ pressed }) => ({ flexShrink: 1, flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: CONTROL, paddingHorizontal: 8, opacity: pressed ? 0.6 : 1 })}
        >
          <Text numberOfLines={1} style={{ flexShrink: 1, color: active ? t.deep : t.muted, fontFamily: HEADING, fontSize: 18, fontWeight: '700' }}>{label}</Text>
          {canSwitch ? <Text style={{ color: t.accent, fontSize: 12 }}>{open ? '▲' : '▼'}</Text> : null}
        </Pressable>
      </TopBar>
      {open ? (
        <View style={{ backgroundColor: t.card, borderBottomWidth: 1, borderBottomColor: t.border }}>
          <View style={{ width: '100%', maxWidth: PAGE_WIDTH, alignSelf: 'center', padding: 8 }}>
            {choices.map((c) => (
              <Pressable key={c.key} onPress={() => choose(c.key)} accessibilityRole="button" aria-selected={active === c.key}
                style={({ pressed }) => ({ paddingVertical: 10, paddingHorizontal: 14, borderRadius: 14, backgroundColor: active === c.key ? t.tint : undefined, opacity: pressed ? 0.6 : 1 })}>
                <Text style={{ color: t.fg, fontSize: 16, fontWeight: '600' }}>{c.name}</Text>
                <Text style={{ color: t.muted, fontSize: 13 }}>{c.detail}</Text>
              </Pressable>
            ))}
          </View>
        </View>
      ) : null}
    </>
  );
}

/** A top-level screen: where you are and the icon bar at the very top, then its title and content. */
export function TabScreen({ active, title, about, action, children }: { active: TopTab; title: string; about?: ReactNode; action?: ReactNode; children: ReactNode }) {
  const t = useTheme();
  return (
    <View style={{ flex: 1, backgroundColor: t.bg }}>
      <OrgHeader />
      <TopTabs active={active} />
      <ScrollView contentContainerStyle={{ width: '100%', maxWidth: PAGE_WIDTH, alignSelf: 'center', paddingHorizontal: 20, paddingTop: 22, paddingBottom: 56 }} keyboardShouldPersistTaps="handled">
        <PageTitle about={about} action={action}>{title}</PageTitle>
        {withActions(children)}
      </ScrollView>
    </View>
  );
}
