/** On one of the person's own links or documents: the Spaces that have a copy, and sharing it in another. */
import { useCallback, useState } from 'react';
import { Text, View } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import { shareStore, type ItemShare, type ShareKind } from './personal-space';
import { knownOrgs, orgParam } from './session';
import { settleNow, syncShares } from './share-sync';
import { sameOrg } from './org-skills';
import { Actions, Body, Button, Card, ErrorText, Note, SectionTitle, useTheme } from './ui';

const STATUS: Record<ItemShare['status'], string> = {
  waiting: 'Not there yet. It is sent as soon as the organization can be reached.',
  shared: '',
  changed: 'The copy there is older than yours.',
  removing: 'Being taken back. This finishes as soon as the organization can be reached.',
  removed: 'Someone there has removed it.',
};

/** What is shared, for a page that also changes or removes the original. */
export function useShares(kind: ShareKind, itemUuid: string) {
  const [shares, setShares] = useState<ItemShare[]>([]);
  const load = useCallback(async () => setShares((await shareStore.list()).filter((s) => s.kind === kind && s.itemUuid === itemUuid)), [kind, itemUuid]);
  useFocusEffect(useCallback(() => {
    let here = true;
    void (async () => { await load(); await syncShares(); if (here) await load(); })().catch(() => { /* shown by the page's own loading */ });
    return () => { here = false; };
  }, [load]));
  return { shares, load };
}

/** “Seeds and Gardening”, for a question about all the copies. */
export const placesOf = (shares: readonly ItemShare[]): string => {
  const names = shares.filter((s) => s.status !== 'removed').map((s) => s.groupName);
  return names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
};

export function SharedIn({ kind, itemUuid, shares, reload }: { kind: ShareKind; itemUuid: string; shares: ItemShare[]; reload: () => Promise<void> }) {
  const t = useTheme();
  const router = useRouter();
  const [orgs, setOrgs] = useState<Array<{ url: string; orgName: string }>>([]);
  const [asking, setAsking] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useFocusEffect(useCallback(() => { void knownOrgs().then(setOrgs).catch(() => {}); }, []));
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true); setError(null);
    try { await fn(); } catch (e) { setError((e as Error).message); } finally { await reload().catch(() => {}); setBusy(false); setAsking(null); }
  };
  const nameOf = (org: string) => orgs.find((o) => sameOrg(o.url, org))?.orgName ?? new URL(org).host;
  const behind = shares.filter((s) => s.status === 'changed');
  return (
    <>
      <SectionTitle>Shared in</SectionTitle>
      {shares.length ? (
        <Card>
          {shares.map((s) => (
            <View key={s.id} style={{ paddingVertical: 6 }}>
              <Text style={{ color: t.fg, fontSize: 16, fontWeight: '600' }}>{s.groupName}</Text>
              <Note>{`${nameOf(s.org)} · since ${new Date(s.sharedAt).toLocaleDateString()}`}</Note>
              {STATUS[s.status] ? <Note>{STATUS[s.status]}</Note> : null}
              {s.error ? <Note tone="danger">{s.error}</Note> : null}
              {asking === s.id ? (
                <>
                  <Body>{`Take it back from ${s.groupName}? Its members can no longer open it there. What someone copied or wrote down stays with them.`}</Body>
                  <Actions even>
                    <Button label="Take it back" kind="danger" busy={busy} onPress={() => void run(async () => { await shareStore.takeBack(s.id); await settleNow([s.id]); })} />
                    <Button label="Leave it" kind="secondary" disabled={busy} onPress={() => setAsking(null)} />
                  </Actions>
                </>
              ) : (
                <Actions>
                  {s.status === 'removed'
                    ? <Button label="Take it off this list" kind="link" onPress={() => void run(() => shareStore.record(s.id, 'gone'))} />
                    : s.status === 'removing' ? null : (
                      <>
                        <Button label="Open there" kind="link" onPress={() => router.push(`/org/${orgParam(s.org)}/${s.kind === 'document' && s.remoteId ? `document/${s.remoteId}` : s.kind === 'document' ? 'documents' : 'assets'}?circleId=${s.groupId}` as never)} />
                        <Button label="Take it back" kind="link" onPress={() => setAsking(s.id)} />
                      </>
                    )}
                </Actions>
              )}
            </View>
          ))}
          {kind === 'document' && behind.length ? (
            <Button label={behind.length === 1 ? 'Update the shared copy' : `Update ${behind.length} shared copies`} busy={busy} onPress={() => void run(() => settleNow(behind.map((s) => s.id)))} />
          ) : null}
        </Card>
      ) : <Body muted>{`Only you have this ${kind}.`}</Body>}
      <ErrorText error={error} />
      <Button label={shares.length ? 'Share it in another Space' : 'Share it in a Space'} kind="secondary" onPress={() => router.push(`/share?kind=${kind}&id=${itemUuid}` as never)} />
    </>
  );
}
