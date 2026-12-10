/** A Space's documents (D-34): rich, co-edited markdown with an activity log. */
import { useLocalSearchParams, useRouter } from 'expo-router';
import { DOCUMENT_TYPE_LABELS, type DocumentSummary } from '@coactos/client-core';
import { useLoad } from '../../../use-load';
import { orgParam } from '../../../session';
import { Body, Button, ErrorText, Row, Screen, SectionTitle, useTheme } from '../../../ui';
import { DocumentIcon } from '../../../icons';

export default function Documents() {
  const t = useTheme();
  const router = useRouter();
  const { circleId } = useLocalSearchParams<{ circleId: string }>();
  const { data, error, session } = useLoad(
    (s, tok) => (circleId ? s.api.documents(tok, circleId) : Promise.resolve({ documents: [] })),
    [circleId],
  );
  const base = session ? `/org/${orgParam(session.instance)}` : '';

  const row = (d: DocumentSummary) => (
    <Row key={d.id} icon={<DocumentIcon color={t.fg} size={20} />}
      title={d.title}
      subtitle={`${DOCUMENT_TYPE_LABELS[d.docType]} · v${d.version} · edited ${new Date(d.updatedAt).toLocaleDateString()}`}
      onPress={() => router.push(`${base}/document/${d.id}?circleId=${circleId}` as never)} />
  );

  return (
    <Screen title="Documents" onBack={() => router.back()}>
      <ErrorText error={error} />
      <Body muted>Write and co-edit documents here. Every change is logged, so a document's history is visible.</Body>
      {circleId ? <Button label="New document" onPress={() => router.push(`${base}/document/new?circleId=${circleId}` as never)} /> : null}
      <SectionTitle>Documents</SectionTitle>
      {data && !data.documents.length ? <Body muted>Nothing here yet.</Body> : null}
      {data?.documents.map(row)}
    </Screen>
  );
}