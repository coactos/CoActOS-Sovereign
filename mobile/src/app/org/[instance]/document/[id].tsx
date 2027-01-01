/**
 * With `?circleId=`, create or edit a Space's document. Without it, read one of your own
 * that an earlier app kept on this organization's server.
 */
import { useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import type { DocumentDetail, DocumentEvent } from '@coactos/client-core';
import { DocumentEditor, DocumentHistory } from '../../../../document-editor';
import { documentStore, shareStore } from '../../../../personal-space';
import { IS_WEB } from '../../../../session';
import { useReport } from '../../../../report';
import { useLoad } from '../../../../use-load';
import { Body, Button, ErrorText, Markdown, Screen, useTheme } from '../../../../ui';

const lines = (events: DocumentEvent[]) => events.map((e) => ({
  id: e.id, at: e.at, text: `${e.actorDisplayName ?? 'Someone'}: ${e.note}`,
}));

export default function DocumentScreen() {
  const { id, circleId } = useLocalSearchParams<{ id: string; circleId?: string }>();
  return circleId ? <SpaceDocument id={id} circleId={circleId} /> : <KeptDocument id={id} />;
}

function SpaceDocument({ id, circleId }: { id: string; circleId: string }) {
  const router = useRouter();
  const isNew = id === 'new';
  const { data, error, act } = useLoad(async (s, tok) => {
    const existing = isNew ? null : (await s.api.document(tok, id, circleId)).document;
    const events = isNew ? [] : (await s.api.documentEvents(tok, id, circleId)).events;
    const mine = existing?.shareId && !IS_WEB ? (await shareStore.list()).find((x) => x.id === existing.shareId)?.itemUuid ?? null : null;
    return { existing, events, mine };
  }, [id, circleId]);
  const back = (ok: boolean) => { if (ok) router.back(); };
  const report = useReport();
  return (
    <Screen title={isNew ? 'New document' : data?.existing?.canChange === false ? data.existing.title : 'Document'} onBack={() => router.back()}>
      <ErrorText error={error} />
      {data?.existing?.canChange === false ? (
        <ReadOnly d={data.existing} mine={data.mine} events={data.events}
          onRemove={data.existing.canRemove ? () => act((s, tok) => s.api.deleteDocument(tok, id, circleId)).then(back) : undefined} />
      ) : isNew || data?.existing ? (
        <DocumentEditor
          existing={data?.existing ?? null}
          onSave={(v) => act((s, tok) => (isNew ? s.api.createDocument(tok, circleId, v) : s.api.updateDocument(tok, id, v, circleId))).then(back)}
          onRemove={data?.existing?.canRemove === false ? undefined : () => act((s, tok) => s.api.deleteDocument(tok, id, circleId)).then(back)}
          removeWarning="Delete this document for everyone in the Space? This cannot be undone."
          history={lines(data?.events ?? [])}
        />
      ) : null}
      {report && data?.existing ? <Button label="Report this document" kind="link" onPress={() => report({ subject: 'document', documentId: id, what: data.existing!.title })} /> : null}
    </Screen>
  );
}

/** One that someone shared from their own documents, or in a place where only some may write. */
function ReadOnly({ d, mine, events, onRemove }: { d: DocumentDetail; mine: string | null; events: DocumentEvent[]; onRemove?: () => Promise<unknown> }) {
  const t = useTheme();
  const router = useRouter();
  const [removing, setRemoving] = useState(false);
  return (
    <>
      <Body muted>{!d.shared ? 'Writing here is for some of its members. Its rules say whom.'
        : d.mine ? `You shared this. Everyone here can read it, and you change it ${mine ? 'in your own document' : 'on the phone you shared it from'}.`
          : `Shared by ${d.sharedBy ?? 'someone who has left'}, who is the only one who can change it.`}</Body>
      {mine ? <Button label="Open my document" onPress={() => router.push(`/personal-document/${mine}` as never)} /> : null}
      {d.description ? <Text style={{ color: t.muted, fontSize: 14 }}>{d.description}</Text> : null}
      {d.tags.length ? <Text style={{ color: t.muted, fontSize: 14 }}>{d.tags.join(', ')}</Text> : null}
      <View style={{ marginVertical: 16 }}><Markdown text={d.content || 'Nothing written yet.'} /></View>
      {onRemove ? (removing ? (
        <>
          <Body>{d.mine ? 'Take this back from here? Your own document stays on your phone.' : 'Remove this for everyone here?'}</Body>
          <Button label={d.mine ? 'Take it back' : 'Remove it'} kind="danger" onPress={() => void onRemove()} />
          <Button label="Leave it" kind="secondary" onPress={() => setRemoving(false)} />
        </>
      ) : <Button label={d.mine ? 'Take it back' : 'Remove from here'} kind="link" onPress={() => setRemoving(true)} />) : null}
      <DocumentHistory history={lines(events)} />
    </>
  );
}

/** Read only: changes are made to the copy on the phone. */
function KeptDocument({ id }: { id: string }) {
  const t = useTheme();
  const router = useRouter();
  const [removing, setRemoving] = useState(false);
  const { data, error, act } = useLoad(async (s, tok) => {
    const [{ document }, { events }, here] = await Promise.all([
      s.api.document(tok, id), s.api.documentEvents(tok, id), IS_WEB ? null : documentStore.imported(s.instance),
    ]);
    return { document, events, onPhone: here ? here.find((d) => d.sourceId === id)?.uuid ?? null : null };
  }, [id]);
  const d = data?.document;
  return (
    <Screen title={d?.title ?? 'Document'} onBack={() => router.back()}>
      <ScrollView>
        <ErrorText error={error} />
        {data && d ? (
          <>
            <Body muted>
              This copy is on the organization’s server and can no longer be changed. {IS_WEB ? 'To work on it, copy it to your phone in My Personal Space there.'
                : data.onPhone ? 'It is also on this phone, where you can change it.' : 'To work on it, copy it to this phone in My Personal Space.'}
            </Body>
            {data.onPhone ? <Button label="Open the one on this phone" onPress={() => router.push(`/personal-document/${data.onPhone}` as never)} /> : null}
            {d.description ? <Text style={{ color: t.muted, fontSize: 14 }}>{d.description}</Text> : null}
            {d.tags.length ? <Text style={{ color: t.muted, fontSize: 14 }}>{d.tags.join(', ')}</Text> : null}
            <Markdown text={d.content || 'Nothing written yet.'} />
            {removing ? (
              <>
                <Body>{data.onPhone
                  ? 'Delete the server’s copy? The one on your phone stays.'
                  : IS_WEB ? 'Delete this for good? If it is not on your phone, this is the only copy.' : 'Delete this for good? It is not on this phone, so this may be the only copy.'}</Body>
                <Button label="Delete it from the server" kind="secondary" onPress={() => void act((s, tok) => s.api.deleteDocument(tok, id)).then((ok) => { if (ok) router.back(); })} />
                <Button label="Keep it" kind="ghost" onPress={() => setRemoving(false)} />
              </>
            ) : <Button label="Delete from the server" kind="link" onPress={() => setRemoving(true)} />}
            <DocumentHistory history={lines(data.events)} />
          </>
        ) : null}
      </ScrollView>
    </Screen>
  );
}
