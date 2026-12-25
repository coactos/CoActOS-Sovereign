/** Raise a tension in a group or the organization. */
import { peopleOnly } from '@coactos/client-core';
import { useState } from 'react';
import { View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useOrg } from '../../../org-context';
import { useLoad } from '../../../use-load';
import { orgParam } from '../../../session';
import { TENSION_KINDS } from '../../../decision-words';
import { Body, Button, ErrorText, Field, PersonPicker, Screen, Segmented } from '../../../ui';

export default function NewTension() {
  const router = useRouter();
  const { circleId } = useLocalSearchParams<{ circleId?: string }>();
  const { session, me } = useOrg();
  const { data } = useLoad(async (s, tok) => ({
    circle: circleId ? await s.api.circle(tok, circleId) : null,
    members: (await s.api.members(tok)).members,
  }), [circleId]);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [kind, setKind] = useState('process');
  const [visibility, setVisibility] = useState<'group' | 'private'>('group');
  const [about, setAbout] = useState<{ did: string; displayName: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const create = async () => {
    if (!session) return;
    setBusy(true);
    setError(null);
    try {
      const r = await session.api.raiseTension(await session.token(), {
        circleId: circleId || null, title, description, kind, visibility, aboutDid: about?.did,
      });
      router.replace(`/org/${orgParam(session.instance)}/tension/${r.tension.id}` as never);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  const people = peopleOnly(data?.members ?? []).filter((p) => p.did !== me?.did);
  return (
    <Screen title={data?.circle ? `Tension in ${data.circle.circle.name}` : 'Raise a tension'} onBack={() => router.back()}>
      <Field label="What is the tension?" value={title} onChangeText={setTitle} maxLength={200} autoFocus />
      <Field label="Describe it (how things are, how they could be)" value={description} onChangeText={setDescription} multiline maxLength={8000} />
      <Segmented label="Kind" value={kind} onChange={setKind} options={Object.entries(TENSION_KINDS)} />
      <Segmented label="Who can see it" value={visibility} onChange={setVisibility}
        options={[['group', data?.circle ? 'The group' : 'Everyone'], ['private', 'Only us two']]} />
      {visibility === 'private' ? (
        about ? <Body>About {about.displayName} · <Body muted>only you two see it</Body></Body>
          : <PersonPicker people={people} emptyText="Nobody else yet." onPick={(did) => setAbout(people.find((p) => p.did === did) ?? null)} />
      ) : null}
      <ErrorText error={error} />
      <View style={{ marginBottom: 24 }}>
        <Button label="Raise it" onPress={create} busy={busy} disabled={!title.trim() || (visibility === 'private' && !about)} />
      </View>
    </Screen>
  );
}
