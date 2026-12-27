/** The membership record: who came, left and became an admin, in an order nobody can alter unseen. `?group=` shows a formal group's. */
import { useState } from 'react';
import { View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import type { MembershipLogEntry } from '@coactos/client-core';
import { recordLines, recordTitle } from '../../../admin-words';
import { useOrg } from '../../../org-context';
import { useLoad } from '../../../use-load';
import { Body, Button, Card, CardTitle, ErrorText, Note, Screen } from '../../../ui';

export default function MembershipRecord() {
  const router = useRouter();
  const { group } = useLocalSearchParams<{ group?: string }>();
  const { me } = useOrg();
  const [older, setOlder] = useState<{ entries: MembershipLogEntry[]; more: boolean } | null>(null);
  const { data, error, session } = useLoad(async (s, tok) => { setOlder(null); return s.api.membershipLog(tok, { circleId: group }); }, [group]);
  const [moreError, setMoreError] = useState<string | null>(null);
  const entries = [...(data?.entries ?? []), ...(older?.entries ?? [])];
  const more = older ? older.more : data?.more;
  const loadMore = async () => {
    try {
      const r = await session!.api.membershipLog(await session!.token(), { circleId: group, before: entries.at(-1)!.seq });
      setOlder({ entries: [...(older?.entries ?? []), ...r.entries], more: r.more });
    } catch (e) { setMoreError((e as Error).message); }
  };
  return (
    <Screen title="Membership record" onBack={() => router.back()}>
      <ErrorText error={error ?? moreError} />
      {data ? (
        <View style={{ marginBottom: 14 }}>
          {data.intact
            ? <Note tone="ok">Checked just now: every entry is signed and follows from the one before it.</Note>
            : <Note tone="danger">This record does not check out. An entry was changed or is missing. Tell whoever runs this server.</Note>}
          {!group && me && !me.isOrgAdmin ? <Body muted style={{ marginTop: 6 }}>You see what concerns the admins. Who joined and left is shown to admins.</Body> : null}
        </View>
      ) : null}
      {entries.map((e) => (
        <Card key={e.seq}>
          <CardTitle>{recordTitle(e)}</CardTitle>
          <Note>{new Date(e.at).toLocaleString()}</Note>
          {recordLines(e).map((l) => <Note key={l}>{l}</Note>)}
        </Card>
      ))}
      {more ? <Button label="Show older" kind="secondary" onPress={() => void loadMore()} /> : null}
    </Screen>
  );
}
