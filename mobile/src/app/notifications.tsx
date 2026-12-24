/** Notifications from every organization, newest first. Each one opens what it is about. */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import { feedsToExtend, mergeFeeds, notificationPath, type FeedItem, type OrgFeed } from '../notification-feed';
import { setUnread, useNotifications, watchNotifications } from '../notification-center';
import { openOrg, orgParam } from '../session';
import { BellIcon } from '../icons';
import { ago, Body, Button, Card, EmptyState, ErrorText, Screen, Segmented, useTheme } from '../ui';

export default function Notifications() {
  const t = useTheme();
  const router = useRouter();
  const orgs = useNotifications();
  const [show, setShow] = useState<'all' | 'unread'>('all');
  const [feeds, setFeeds] = useState<OrgFeed[] | null>(null);
  const [failed, setFailed] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Only the latest load may fill the page (switching between all and unread overlaps them).
  const turn = useRef(0);
  // Reload when something arrives in any organization, or was read elsewhere.
  const news = orgs.map((o) => `${o.org} ${o.latest} ${o.unread}`).join('|');
  const list = useRef(orgs);
  list.current = orgs;

  const load = useCallback(async () => {
    const mine = ++turn.current;
    const lost: string[] = [];
    const got = await Promise.all(list.current.map(async ({ org, orgName }): Promise<OrgFeed | null> => {
      try {
        const s = await openOrg(org);
        const r = await s.api.notifications(await s.token(), { unread: show === 'unread' });
        setUnread(org, r.unread);
        return { org, orgName, items: r.notifications, more: r.more ?? false };
      } catch { lost.push(orgName); return null; }
    }));
    if (mine !== turn.current) return;
    setFeeds(got.filter((f) => f !== null));
    setFailed(lost);
  }, [show]);
  useEffect(() => { void load(); }, [load, news]);
  useFocusEffect(useCallback(() => { void watchNotifications(); void load(); }, [load]));

  const older = async () => {
    if (!feeds) return;
    setBusy(true); setError(null);
    const mine = turn.current;
    try {
      const longer = await Promise.all(feedsToExtend(feeds).map(async (f) => {
        const s = await openOrg(f.org);
        const r = await s.api.notifications(await s.token(), { before: f.items[f.items.length - 1].id, unread: show === 'unread' });
        return { ...f, items: [...f.items, ...r.notifications], more: r.more ?? false };
      }));
      if (mine === turn.current) setFeeds(feeds.map((f) => longer.find((l) => l.org === f.org) ?? f));
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };

  const open = async (n: FeedItem) => {
    setError(null);
    if (!n.read) {
      try {
        const s = await openOrg(n.org);
        setUnread(n.org, (await s.api.markNotificationsRead(await s.token(), { ids: [n.id] })).unread);
      } catch (e) { setError((e as Error).message); }
    }
    const path = notificationPath(n.link);
    if (path) router.push(`/org/${orgParam(n.org)}/${path}` as never);
  };

  const readAll = async () => {
    setBusy(true); setError(null);
    try {
      await Promise.all(orgs.filter((o) => o.unread).map(async ({ org }) => {
        const s = await openOrg(org);
        setUnread(org, (await s.api.markNotificationsRead(await s.token(), { all: true })).unread);
      }));
      await load();
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };

  const { items, more } = mergeFeeds(feeds ?? []);
  const unread = orgs.reduce((n, o) => n + o.unread, 0);
  return (
    <Screen title="Notifications" onBack={() => (router.canGoBack() ? router.back() : router.replace('/spaces'))}>
      <Segmented label="Show" hideLabel value={show} onChange={setShow} options={[['all', 'All'], ['unread', unread ? `Unread (${unread})` : 'Unread']]} />
      <ErrorText error={error} />
      {failed.length ? <Body muted>Could not reach {failed.join(' or ')}, so its notifications are missing here.</Body> : null}
      {unread ? <Button label="Mark all as read" kind="link" busy={busy} onPress={() => void readAll()} /> : null}
      {feeds && !items.length && !failed.length ? (
        <EmptyState icon={<BellIcon color={t.muted} size={32} />} title={show === 'unread' ? 'You’re all caught up' : 'Nothing yet'}
          hint={show === 'unread' ? undefined : 'You’ll hear here about decisions, votes, tasks, roles, agreements and more.'} />
      ) : null}
      {items.length ? (
        <Card flush>
          {items.map((n, i) => (
            <Pressable key={`${n.org} ${n.id}`} accessibilityRole="button" accessibilityLabel={`${n.read ? '' : 'Unread. '}${n.title}`} onPress={() => void open(n)}
              style={({ pressed }) => ({ flexDirection: 'row', gap: 12, paddingVertical: 14, paddingHorizontal: 16, borderTopWidth: i ? 1 : 0, borderColor: t.border, backgroundColor: pressed ? t.tint : 'transparent' })}>
              <View style={{ width: 10, height: 10, borderRadius: 5, marginTop: 6, backgroundColor: n.read ? 'transparent' : t.dot }} />
              <View style={{ flex: 1 }}>
                <Text style={{ color: t.fg, fontSize: 16, lineHeight: 22, fontWeight: n.read ? '400' : '700' }}>{n.title}</Text>
                {n.body ? <Text style={{ color: t.muted, fontSize: 14, lineHeight: 20 }}>{n.body}</Text> : null}
                <Text style={{ color: t.muted, fontSize: 13, marginTop: 3 }}>{ago(n.createdAt)}{orgs.length > 1 ? ` · ${n.orgName}` : ''}</Text>
              </View>
            </Pressable>
          ))}
        </Card>
      ) : null}
      {more ? <Button label="Show older" kind="secondary" busy={busy} onPress={() => void older()} /> : null}
    </Screen>
  );
}
