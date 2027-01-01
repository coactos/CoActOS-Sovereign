/** After a restore: what came back, and what each organization still has that should come back too. */
import { useCallback, useState } from 'react';
import { Text } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import { SKILL_LEVEL_LABELS } from '@coactos/client-core';
import { restoredData, type RestoreState } from '../personal-space';
import { SharedProfileView } from '../profile-choice';
import { syncProfiles } from '../profile-sync';
import { orgAddress, organizationAt } from '../restore-rules';
import { settle, unsettledAt, type Unsettled } from '../restored-orgs';
import { instances, shellClient, type SavedInstance } from '../shell-client';
import { started } from '../getting-started';
import { syncSkills } from '../skill-sync';
import { Body, Button, Card, ErrorText, Field, Screen, SectionTitle, useTheme } from '../ui';

export default function RestoredScreen() {
  const router = useRouter();
  const [state, setState] = useState<RestoreState | null>(null);
  const [orgs, setOrgs] = useState<SavedInstance[]>([]);
  const [address, setAddress] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useFocusEffect(useCallback(() => {
    setOrgs(instances.list());
    restoredData.state().then((s) => { setState(s); if (s) started.wordsWritten(); }, (e: Error) => setError(e.message));
  }, []));

  const add = async () => {
    setBusy(true); setError(null);
    try {
      const url = orgAddress(address);
      await organizationAt(shellClient().client(url), url);
      await shellClient().signInTo(url);
      setAddress(''); setOrgs(instances.list());
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };

  return (
    <Screen title="Your identity is back">
      {state?.source === 'backup' ? (
        <>
          <Body>Everything from your backup of {new Date(state.backupAt!).toLocaleString()} is on this phone: your organizations, documents, links, skills, profiles and connections.</Body>
          <Body muted>Not in a backup: the things your links lead to, and Spaces and invitations kept by this phone’s own trust agent, which starts again with an identity of its own.</Body>
        </>
      ) : state?.source === 'phone' ? (
        <>
          <Body>Your documents, links, skills and connections are unlocked.</Body>
          <Body muted>Your phone’s backup does not hold keys, or what is kept with them: your profiles, and Spaces and invitations kept by this phone’s own trust agent. An organization that has your profile can give it back below. If an organization is missing, add it by its address.</Body>
        </>
      ) : state ? (
        <>
          <Body>You can use your organizations again, without a new invitation.</Body>
          <Body muted>Your words alone do not bring back documents, links, private profile details or connections from your old phone. If you find a backup file, it can only be used on a phone without an identity.</Body>
        </>
      ) : null}
      <Body muted>Your messages come back from your organizations when you open a chat. To keep what is on this phone safe from now on, make a new backup: Settings, Back up this phone.</Body>

      <SectionTitle>Your organizations</SectionTitle>
      {orgs.length === 0 ? <Body muted>None on this phone yet.</Body> : null}
      {orgs.map((o) => <OrgToSettle key={o.url} org={o} />)}

      <SectionTitle>Add another organization</SectionTitle>
      <Body muted>Any organization you had joined. You do not need an invitation.</Body>
      <Field label="Its address" value={address} onChangeText={setAddress} keyboardType="url" autoCapitalize="none" autoCorrect={false} placeholder="https://…" />
      <ErrorText error={error} />
      <Button label="Add" kind="secondary" onPress={() => void add()} busy={busy} disabled={!address.trim()} />

      <Button label="Continue" onPress={() => router.replace('/spaces')} />
    </Screen>
  );
}

function OrgToSettle({ org }: { org: SavedInstance }) {
  const t = useTheme();
  const [found, setFound] = useState<Unsettled | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [replacing, setReplacing] = useState(false);

  const look = useCallback(() => {
    setError(null);
    unsettledAt(org.url).then(setFound, () => setError(`${org.orgName} could not be reached. Nothing is sent to it until it can be.`));
  }, [org.url, org.orgName]);
  useFocusEffect(look);

  const choose = async (choice: 'theirs' | 'mine') => {
    setBusy(true); setError(null);
    try {
      await settle(found!, choice);
      setFound(null);
      void syncSkills(org.url); void syncProfiles(org.url);
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };

  const profile = found?.ask.profile ? found.profile.profile : null;
  return (
    <Card>
      <Text style={{ color: t.fg, fontSize: 17, fontWeight: '600' }}>{org.orgName}</Text>
      <ErrorText error={error} />
      {error ? <Button label="Try again" kind="link" onPress={look} /> : null}
      {found === undefined && !error ? <Body muted>Checking…</Body> : null}
      {found === null ? <Body muted>Ready to use.</Body> : null}
      {found ? (
        <>
          <Body>{org.orgName} has something of yours that is not on this phone. Nothing is sent there until you choose.</Body>
          {found.ask.skills ? (
            <>
              <Body muted>Your skills there:</Body>
              {found.skills.skills.map((s) => <Text key={s.uuid} style={{ color: t.fg, fontSize: 14, marginBottom: 4 }}>{s.name} · {SKILL_LEVEL_LABELS[s.mastery]}</Text>)}
              {found.skills.skills.length === 0 ? <Body>None. The skills on this phone would stay hidden from it.</Body> : null}
            </>
          ) : null}
          {profile ? <><Body muted style={{ marginTop: 8 }}>Your profile there:</Body><SharedProfileView profile={profile} /></> : null}
          {replacing ? (
            <>
              <Body>{org.orgName} will get what is on this phone, and what it has now is gone. This cannot be undone.</Body>
              <Button label="Replace what it has" kind="secondary" busy={busy} onPress={() => void choose('mine')} />
              <Button label="Go back" kind="ghost" onPress={() => setReplacing(false)} />
            </>
          ) : (
            <>
              <Button label="Bring it back to this phone" busy={busy} onPress={() => void choose('theirs')} />
              <Button label="Use what is on this phone instead" kind="ghost" disabled={busy} onPress={() => setReplacing(true)} />
              <Body muted style={{ fontSize: 14 }}>Bringing it back shows no organization more than it sees now: skills it does not have stay hidden from it.</Body>
            </>
          )}
        </>
      ) : null}
    </Card>
  );
}
