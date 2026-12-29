/** Organization admins: a card in the Lobby when the backups of their server have stopped, or were never set up. */
import { useCallback, useState } from 'react';
import { useFocusEffect, useRouter } from 'expo-router';
import type { BackupStatus } from '@coactos/client-core';
import { backupCard } from './backup-words';
import { openOrg, orgParam } from './session';
import { Actions, Body, Button, Card, CardTitle } from './ui';

const KEY = (org: string) => `coactos-shell:backups-seen:${org}`;

export function BackupNotice({ org, name, admin }: { org: string; name: string; admin: boolean }) {
  const router = useRouter();
  const [found, setFound] = useState<{ org: string; status: BackupStatus } | null>(null);
  const [closed, setClosed] = useState<string | null>(null);
  useFocusEffect(useCallback(() => {
    if (!admin) return undefined;
    let here = true;
    openOrg(org).then(async (s) => s.api.backups(await s.token())).then((status) => { if (here) setFound({ org, status }); }).catch(() => { /* a server from before 1.0.17, or away */ });
    return () => { here = false; };
  }, [org, admin]));
  const card = admin && found?.org === org ? backupCard(found.status, name) : null;
  if (!card || closed === org || (card.once && localStorage.getItem(KEY(org)))) return null;
  return (
    <Card>
      <CardTitle>{card.title}</CardTitle>
      <Body muted>{card.body}</Body>
      <Actions>
        <Button label="See backups" onPress={() => router.push(`/org/${orgParam(org)}/backups` as never)} />
        <Button label="Not now" kind="secondary" onPress={() => { if (card.once) localStorage.setItem(KEY(org), '1'); setClosed(org); }} />
      </Actions>
    </Card>
  );
}
