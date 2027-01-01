/** After a restore: an organization may still have something of the person's that has to be settled first. */
import { useCallback, useState } from 'react';
import { useFocusEffect, useRouter } from 'expo-router';
import { waitingForChoice } from './restored-orgs';
import { knownOrgs } from './session';
import { Body, Button, Card } from './ui';

export function RestoredNotice() {
  const router = useRouter();
  const [waiting, setWaiting] = useState<string[]>([]);
  useFocusEffect(useCallback(() => {
    void (async () => {
      const orgs = await knownOrgs();
      const urls = await waitingForChoice(orgs.map((o) => o.url));
      setWaiting(orgs.filter((o) => urls.includes(o.url)).map((o) => o.orgName));
    })().catch(() => { /* shown again next time */ });
  }, []));
  if (!waiting.length) return null;
  return (
    <Card strong>
      <Body>You restored this phone. {waiting.join(' and ')} may still have skills or a profile of yours. Nothing is sent there until that is settled.</Body>
      <Button label="See what is there" onPress={() => router.push('/restored' as never)} />
    </Card>
  );
}
