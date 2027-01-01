/** One of the person's own documents, kept on this phone only. `new` starts one. */
import { useCallback, useState } from 'react';
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { useBack } from '../../go-back';
import { DocumentEditor, type DocumentFields } from '../../document-editor';
import { documentStore, type OwnDocument, type OwnDocumentEvent } from '../../personal-space';
import { IS_WEB } from '../../session';
import { SharedIn, placesOf, useShares } from '../../shared-in';
import { syncShares } from '../../share-sync';
import { Body, ErrorText, Screen } from '../../ui';

export default function PersonalDocument() {
  const router = useRouter();
  const back = useBack('/personal');
  const { id } = useLocalSearchParams<{ id: string }>();
  const isNew = id === 'new';
  const [data, setData] = useState<{ document: OwnDocument; events: OwnDocumentEvent[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { shares, load: loadShares } = useShares('document', id);

  useFocusEffect(useCallback(() => {
    if (IS_WEB || isNew) return;
    documentStore.get(id).then(setData, (e: Error) => setError(e.message));
  }, [id, isNew]));

  const run = async (fn: () => Promise<unknown>) => {
    setError(null);
    try { await fn(); router.back(); } catch (e) { setError((e as Error).message); }
  };

  return (
    <Screen title={isNew ? 'New document' : 'My document'} onBack={back}>
      <ErrorText error={error} />
      {IS_WEB ? <Body>Your documents are on your phone. Open them in the CoActOS app.</Body> : null}
      {!IS_WEB && (isNew || data) ? (
        <DocumentEditor
          existing={data?.document ?? null}
          onSave={async (v: DocumentFields) => {
            if (!placesOf(shares)) return run(() => (isNew ? documentStore.create(v) : documentStore.update(id, v)));
            // Stay, because the shared copies can now be brought up to date.
            setError(null);
            try { await documentStore.update(id, v); setData(await documentStore.get(id)); await loadShares(); } catch (e) { setError((e as Error).message); }
          }}
          onRemove={() => run(async () => { await documentStore.remove(id); void syncShares(); })}
          removeWarning={placesOf(shares) ? `Delete this document? It is taken back from ${placesOf(shares)} too, and this cannot be undone.` : 'Delete this document? It is only on this phone, so this cannot be undone.'}
          extra={data ? <SharedIn kind="document" itemUuid={id} shares={shares} reload={loadShares} /> : null}
          history={(data?.events ?? []).map((e) => ({ id: e.id, at: e.at, text: e.note }))}
        />
      ) : null}
    </Screen>
  );
}
