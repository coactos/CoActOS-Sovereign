/**
 * With `?circleId=`, a Space's documents (D-34): rich, co-edited markdown with an activity log.
 * Without it, what earlier versions of the app kept on this organization's server for the
 * person alone: documents and copies of assets, read only.
 */
import { useLocalSearchParams, useRouter } from 'expo-router';
import { DOCUMENT_TYPE_LABELS, type DocumentSummary } from '@coactos/client-core';
import { Text } from 'react-native';
import { useOrg } from '../../../org-context';
import { useLoad } from '../../../use-load';
import { IS_WEB, orgParam } from '../../../session';
import { Body, Button, Card, ErrorText, Row, Screen, SectionTitle, useTheme } from '../../../ui';
import { DocumentIcon } from '../../../icons';

export default function Documents() {
  const t = useTheme();
  const router = useRouter();
  const { circleId } = useLocalSearchParams<{ circleId?: string }>();
  const { data, error, session } = useLoad(
    async (s, tok) => {
      const [{ documents, canAdd }, { assets }] = await Promise.all([
        s.api.documents(tok, circleId), circleId ? Promise.resolve({ assets: [] }) : s.api.myAssets(tok),
      ]);
      return { documents, assets, canAdd };
    },
    [circleId],
  );
  const { me } = useOrg();
  const org = me?.org.name ?? 'this organization';
  const scope = circleId ? `?circleId=${encodeURIComponent(circleId)}` : '';
  const base = session ? `/org/${orgParam(session.instance)}` : '';

  const row = (d: DocumentSummary) => (
    <Row key={d.id} icon={<DocumentIcon color={t.fg} size={20} />}
      title={d.title}
      subtitle={`${DOCUMENT_TYPE_LABELS[d.docType]} · v${d.version}${d.sharedBy ? ` · shared by ${d.mine ? 'you' : d.sharedBy}` : ''}${d.draftedBy ? ` · drafted by ${d.draftedBy} (AI agent)` : ''} · edited ${new Date(d.updatedAt).toLocaleDateString()}`}
      onPress={() => router.push(`${base}/document/${d.id}${scope}` as never)} />
  );

  return (
    <Screen title={circleId ? 'Documents' : 'Kept here for you'} onBack={() => router.back()}>
      <ErrorText error={error} />
      <Body muted>
        {circleId
          ? 'What is written here can be edited by everyone who may write here, and its history shows every change. What someone shared from their own documents is changed only by them.'
          : `Documents an earlier version of the app kept on ${org}’s server for you. Other members cannot open them. New ones are kept only on your phone; copy these there in My Personal Space${IS_WEB ? ', in the app' : ''}.`}
      </Body>
      {circleId && data && data.canAdd === false ? <Body muted>Adding documents here is for some of its members. Its rules say whom.</Body> : null}
      {circleId && data && data.canAdd !== false ? <Button label="New document" onPress={() => router.push(`${base}/document/new${scope}` as never)} /> : null}
      <SectionTitle>Documents</SectionTitle>
      {data && !data.documents.length ? <Body muted>Nothing here yet.</Body> : null}
      {data?.documents.map(row)}
      {data?.assets.length ? (
        <>
          <SectionTitle>Earlier copies of your assets</SectionTitle>
          <Body muted>
            Sent to {org} by earlier versions of the app, or added from a browser. They are no longer updated, and only you are shown them. Links added from a browser may exist only here.
          </Body>
          {data.assets.map((a) => (
            <Card key={a.id}>
              <Text style={{ color: t.fg, fontWeight: '600' }}>{a.name}</Text>
              <Text style={{ color: t.muted, fontSize: 14 }} selectable>{a.contentRef}</Text>
            </Card>
          ))}
        </>
      ) : null}
    </Screen>
  );
}