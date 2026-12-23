/** The person's own documents in the Personal Space, and copying in the ones organizations' servers still hold. */
import { useCallback, useState } from 'react';
import { Text } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import { DOCUMENT_TYPE_LABELS } from '@coactos/client-core';
import { importDocuments, type ImportResult } from './document-import';
import { DocumentIcon } from './icons';
import { documentStore, type OwnDocumentSummary } from './personal-space';
import { openOrg, orgParam } from './session';
import { Body, Button, Card, ErrorText, Row, SectionTitle, useTheme } from './ui';

export function DocumentsSection({ orgs }: { orgs: Array<{ url: string; orgName: string }> }) {
  const t = useTheme();
  const router = useRouter();
  const [documents, setDocuments] = useState<OwnDocumentSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => { documentStore.list().then(setDocuments, (e: Error) => setError(e.message)); }, []);
  useFocusEffect(load);
  return (
    <>
      <SectionTitle>Your documents</SectionTitle>
      <Body muted>Your documents are only on this phone. No organization gets them.</Body>
      <Body>The app cannot back them up yet. If you lose this phone or remove the app, they may be gone. Your recovery phrase brings back your identity, not your documents.</Body>
      <ErrorText error={error} />
      <Button label="New document" onPress={() => router.push('/personal-document/new' as never)} />
      {documents?.length === 0 ? <Body muted>No documents yet.</Body> : null}
      {documents?.map((d) => (
        <Row key={d.uuid} icon={<DocumentIcon color={t.fg} size={20} />} title={d.title}
          subtitle={`${DOCUMENT_TYPE_LABELS[d.docType]} · v${d.version} · edited ${new Date(d.updatedAt).toLocaleDateString()}`}
          onPress={() => router.push(`/personal-document/${d.uuid}` as never)} />
      ))}
      {orgs.map((o) => <KeptByOrganization key={o.url} org={o.url} orgName={o.orgName} onCopied={load} />)}
    </>
  );
}

const count = (n: number) => `${n} document${n === 1 ? '' : 's'}`;

/** Shown only while an organization's server still has something of the person's own. */
function KeptByOrganization({ org, orgName, onCopied }: { org: string; orgName: string; onCopied: () => void }) {
  const t = useTheme();
  const router = useRouter();
  const [there, setThere] = useState<{ documents: number; toCopy: number; assets: number } | null>(null);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const s = await openOrg(org);
    const token = await s.token();
    const [{ documents }, { assets }, here] = await Promise.all([s.api.documents(token), s.api.myAssets(token), documentStore.imported(org)]);
    const ids = new Set(here.map((h) => h.sourceId));
    setThere({ documents: documents.length, toCopy: documents.filter((d) => !ids.has(d.id)).length, assets: assets.length });
  }, [org]);
  useFocusEffect(useCallback(() => {
    setError(null);
    load().catch(() => setError(`${orgName} could not be reached, so the app cannot tell whether its server still has documents of yours.`));
  }, [load, orgName]));

  const copy = async () => {
    setBusy(true); setError(null);
    try {
      const s = await openOrg(org);
      setResult(await importDocuments({
        list: async () => (await s.api.documents(await s.token())).documents,
        read: async (id) => {
          const token = await s.token();
          const [{ document }, { events }] = await Promise.all([s.api.document(token, id), s.api.documentEvents(token, id)]);
          return { document, events };
        },
        imported: async () => (await documentStore.imported(org)).map((h) => h.sourceId),
        store: (d) => documentStore.import(org, d),
      }));
      setAsking(false);
      onCopied();
      await load();
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };

  if (error && !there) return <Body muted style={{ fontSize: 13 }}>{error}</Body>;
  if (!there || (!there.documents && !there.assets)) return null;
  return (
    <Card>
      <Text style={{ color: t.fg, fontSize: 16, fontWeight: '600' }}>Still on {orgName}’s server</Text>
      {there.documents ? (
        <Body muted>
          An earlier version of the app kept {count(there.documents)} of yours there. Other members cannot open them.
          {there.toCopy ? '' : ' All of them are on this phone too.'}
        </Body>
      ) : null}
      {there.assets ? <Body muted>It also has earlier copies of your assets.</Body> : null}
      <ErrorText error={error} />
      {result ? (
        <Body>
          {result.complete ? `${count(result.copied)} copied and checked. Everything ${orgName} had is on this phone.` : `${count(result.copied)} copied and checked, but not everything is here yet.`}
          {result.failed.map((f) => ` “${f.title}” was not copied: ${f.error}`).join('')}
        </Body>
      ) : null}
      {there.toCopy ? (asking ? (
        <>
          <Body>Copy {count(there.toCopy)}, with their history, to this phone? The copies on the server stay there and are not changed.</Body>
          <Button label="Copy to this phone" busy={busy} onPress={() => void copy()} />
          <Button label="Not now" kind="ghost" onPress={() => setAsking(false)} />
        </>
      ) : <Button label={`Copy ${count(there.toCopy)} to this phone`} onPress={() => setAsking(true)} />) : null}
      <Button label="See what is there" kind="link" onPress={() => router.push(`/org/${orgParam(org)}/documents` as never)} />
    </Card>
  );
}
