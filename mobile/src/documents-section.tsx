/** The person's own documents and links in the Personal Space, and copying in the ones organizations' servers still hold. */
import { useCallback, useState } from 'react';
import { Text } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import { DOCUMENT_TYPE_LABELS } from '@coactos/client-core';
import { importDocuments, type ImportResult } from './document-import';
import { DocumentIcon } from './icons';
import { shortAddress } from './own-link';
import { documentStore, personalSpace, shareStore, type Asset, type OwnDocumentSummary } from './personal-space';
import { openOrg, orgParam } from './session';
import { Body, Button, Card, ErrorText, ListSection, SectionLabel, SectionPart, SectionRow, ShortList, useTheme } from './ui';

const ABOUT = 'What you write here is only on this phone and in the backups you make. Organizations get nothing, except a copy of what you choose to share in one of their Spaces. A link is a bookmark to something you keep elsewhere, such as a website, a shared folder or a file: only its name and address are saved here. Your 24 words alone do not bring any of this back, so make a backup now and then.';

export function DocumentsSection({ orgs }: { orgs: Array<{ url: string; orgName: string }> }) {
  const t = useTheme();
  const router = useRouter();
  const [documents, setDocuments] = useState<OwnDocumentSummary[] | null>(null);
  const [links, setLinks] = useState<Asset[] | null>(null);
  const [shared, setShared] = useState<Map<string, string[]>>(new Map());
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => {
    setAdding(false);
    Promise.all([documentStore.list(), personalSpace.listAssets(), shareStore.list()]).then(([d, l, s]) => {
      setDocuments(d); setLinks(l);
      const where = new Map<string, string[]>();
      for (const x of s) if (x.status !== 'removed' && x.status !== 'removing') where.set(x.itemUuid, [...(where.get(x.itemUuid) ?? []), x.groupName]);
      setShared(where);
    }, (e: Error) => setError(e.message));
  }, []);
  useFocusEffect(load);
  const open = (path: string) => router.push(path as never);
  const sharedIn = (uuid: string) => { const at = shared.get(uuid); return !at ? '' : ` · shared in ${at.length === 1 ? at[0] : `${at.length} Spaces`}`; };
  const many = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
  const summary = !documents || !links ? '…' : documents.length + links.length === 0 ? 'None yet'
    : [documents.length ? many(documents.length, 'document') : '', links.length ? many(links.length, 'link') : ''].filter(Boolean).join(' · ');
  return (
    <>
      <ErrorText error={error} />
      <ListSection icon={<DocumentIcon color={t.accent} size={22} />} title="Documents" summary={summary} about={ABOUT} addLabel="Add a document or link" onAdd={() => setAdding(!adding)}>
        {documents?.length === 0 && links?.length === 0 ? <SectionPart><Body muted>Write a note here, or save a link to something you keep elsewhere.</Body></SectionPart> : null}
        <ShortList items={documents ?? []} things="documents" render={(d) => (
          <SectionRow key={d.uuid} title={d.title} subtitle={`${DOCUMENT_TYPE_LABELS[d.docType]} · edited ${new Date(d.updatedAt).toLocaleDateString()}${sharedIn(d.uuid)}`} onPress={() => open(`/personal-document/${d.uuid}`)} />
        )} />
        {links?.length ? <SectionLabel>Links</SectionLabel> : null}
        <ShortList items={links ?? []} things="links" render={(l) => (
          <SectionRow key={l.uuid} title={l.name} subtitle={`${shortAddress(l.contentRef)}${sharedIn(l.uuid)}`} onPress={() => open(`/my-link/${l.uuid}`)} />
        )} />
        {orgs.map((o) => <KeptByOrganization key={o.url} org={o.url} orgName={o.orgName} onCopied={load} />)}
      </ListSection>
      {adding ? (
        <Card>
          <Button label="Write a document" onPress={() => open('/personal-document/new')} />
          <Button label="Save a link" kind="secondary" onPress={() => open('/my-link/new')} />
        </Card>
      ) : null}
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

  if (error && !there) return <SectionPart><Body muted style={{ fontSize: 14 }}>{error}</Body></SectionPart>;
  if (!there || (!there.documents && !there.assets)) return null;
  return (
    <SectionPart>
      <Text style={{ color: t.fg, fontSize: 16, fontWeight: '600' }}>Still on {orgName}’s server</Text>
      {there.documents ? (
        <Body muted>
          An earlier version of the app kept {count(there.documents)} of yours there. Other members cannot open them.
          {there.toCopy ? '' : ' All of them are on this phone too.'}
        </Body>
      ) : null}
      {there.assets ? <Body muted>It also has earlier copies of your links.</Body> : null}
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
    </SectionPart>
  );
}
