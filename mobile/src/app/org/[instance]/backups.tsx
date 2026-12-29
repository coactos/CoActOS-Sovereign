/** Organization admins: when the last backup of their server was, where it went, and what to do when they stop. */
import { ActivityIndicator, Linking, View } from 'react-native';
import { useRouter } from 'expo-router';
import { BACKUP_GUIDE, whenIt } from '../../../backup-words';
import { useOrg } from '../../../org-context';
import { useLoad } from '../../../use-load';
import { Actions, Badge, Body, Button, Card, CardTitle, ErrorText, Note, Screen } from '../../../ui';

export default function Backups() {
  const router = useRouter();
  const { me } = useOrg();
  const name = me?.org.name ?? 'This organization';
  const { data: b, error } = useLoad((s, tok) => s.api.backups(tok), []);
  const guide = <Actions><Button label="Open the backup guide" kind={b?.state === 'ok' ? 'secondary' : 'primary'} onPress={() => void Linking.openURL(BACKUP_GUIDE)} /></Actions>;
  return (
    <Screen title="Backups" onBack={() => router.back()}>
      <ErrorText error={error} />
      {!b && !error ? <ActivityIndicator /> : null}
      {b?.last ? (
        <Card>
          <View style={{ flexDirection: 'row', marginBottom: 6 }}><Badge label={b.state === 'late' ? 'Stopped' : 'Working'} tone={b.state === 'late' ? 'danger' : 'ok'} /></View>
          <CardTitle>{`Last good backup: ${whenIt(b.last.at)}`}</CardTitle>
          <Body>{`It went to: ${b.last.place}.`}</Body>
          {b.failedAt ? <Body>{`The last try, ${whenIt(b.failedAt)}, did not work.${b.state === 'ok' ? ' The next one is tonight.' : ''}`}</Body> : null}
          {b.state === 'late' ? <Note>{`If ${name}’s server broke now, everything since then would be lost.`}</Note> : null}
        </Card>
      ) : null}
      {b && !b.last ? (
        <Card>
          <CardTitle>{b.state === 'late' ? 'No backup has arrived yet' : 'No backups that this server knows of'}</CardTitle>
          <Body>{b.state === 'late' && b.failedAt ? `The last try was ${whenIt(b.failedAt)}, and it did not work.` : b.hosted ? 'It hears of one after each night.' : `If ${name}’s server broke, everything in it would be lost.`}</Body>
        </Card>
      ) : null}
      {b ? (
        <Card>
          <CardTitle>How it works</CardTitle>
          <Body>{b.hosted ? `Whoever hosts ${name}’s server looks after its backups. If they stop, tell them.` : 'Every night a copy is locked with a key and sent to a place you choose: storage you rent, a drive you have already, or a disk of your own. It is set up once, on the computer the server runs on.'}</Body>
          <Note>Admins get a notice when there has been no good backup for two days.</Note>
          {b.hosted ? null : guide}
        </Card>
      ) : null}
    </Screen>
  );
}
