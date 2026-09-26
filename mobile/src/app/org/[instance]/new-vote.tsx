/** Start a quick vote for a group (its members vote) or the whole organization. */
import { useState } from 'react';
import { View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import type { VoteType } from '@coactos/client-core';
import { useOrg } from '../../../org-context';
import { useLoad } from '../../../use-load';
import { orgParam } from '../../../session';
import { VOTE_TYPES } from '../../../decision-words';
import { Body, Button, Checkbox, ErrorText, Field, Screen, Segmented } from '../../../ui';

export default function NewVote() {
  const router = useRouter();
  const { circleId, conversationId } = useLocalSearchParams<{ circleId?: string; conversationId?: string }>();
  const { session } = useOrg();
  const { data } = useLoad((s, tok) => (circleId ? s.api.circle(tok, circleId) : Promise.resolve(null)), [circleId]);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [type, setType] = useState<VoteType>('yes_no');
  const [options, setOptions] = useState('');
  const [anonymous, setAnonymous] = useState(false);
  const [allowAbstain, setAllowAbstain] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const optionList = options.split('\n').map((o) => o.trim()).filter(Boolean);

  const create = async () => {
    if (!session) return;
    setBusy(true);
    setError(null);
    try {
      const v = await session.api.createVote(await session.token(), {
        circleId: circleId || null, ...(conversationId ? { conversationId } : {}), title, description, voteType: type, anonymous, allowAbstain,
        ...(type === 'yes_no' ? {} : { options: optionList }),
      });
      if (conversationId) {
        // The chat only carries a pointer; the vote itself is an ordinary shared record.
        await (await session.chat()).send(conversationId, { t: 'vote', voteId: v.vote.id, title: v.vote.title });
        router.back();
        return;
      }
      router.replace(`/org/${orgParam(session.instance)}/vote/${v.vote.id}` as never);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  return (
    <Screen title={data ? `Vote in ${data.circle.name}` : 'Vote for the whole organization'} onBack={() => router.back()}>
      <Field label="Question" value={title} onChangeText={setTitle} maxLength={200} autoFocus />
      <Field label="More detail (optional)" value={description} onChangeText={setDescription} multiline maxLength={4000} />
      <Segmented label="Kind of vote" value={type} onChange={setType} options={Object.entries(VOTE_TYPES) as Array<[VoteType, string]>} />
      {type === 'yes_no' ? null : <Field label="Options (one per line)" value={options} onChangeText={setOptions} multiline />}
      <Checkbox label="Anonymous (nobody sees who voted what)" checked={anonymous} onChange={setAnonymous} />
      <Checkbox label="People may abstain" checked={allowAbstain} onChange={setAllowAbstain} />
      <Body muted>{conversationId ? 'Everyone in this conversation can vote.' : data ? `Everyone in ${data.circle.name} can vote.` : 'Everyone in the organization can vote.'} It closes when everyone has voted, or when you close it.</Body>
      <ErrorText error={error} />
      <View style={{ marginBottom: 24 }}>
        <Button label="Open the vote" onPress={create} busy={busy} disabled={!title.trim() || (type !== 'yes_no' && optionList.length < 2)} />
      </View>
    </Screen>
  );
}
