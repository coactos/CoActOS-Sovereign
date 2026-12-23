/** The device's PersonalSpace: your own assets, kept on this device (P3a). */
import { useCallback, useState } from 'react';
import { Text, View } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import { Body, Button, Card, ErrorText, Field, Row, Screen, SectionTitle, useTheme } from '../ui';
import { personalSpace, type Asset, type AssetVersion } from '../personal-space';
import { browserClient, IS_WEB, knownOrgs, openOrg, orgParam, WEB_INSTANCE } from '../session';
import { currentOrg } from '../shell-client';
import { SkillsSection, WebSkills } from '../skills-section';
import { DOCUMENT_TYPE_LABELS, type DocumentSummary } from '@coactos/client-core';

export default function Personal() {
  const t = useTheme();
  const router = useRouter();
  const [assets, setAssets] = useState<Asset[]>([]);
  const [summary, setSummary] = useState<{ spaces: number; assets: number; shared: number } | null>(null);
  const [name, setName] = useState('');
  const [ref, setRef] = useState('');
  const [digest, setDigest] = useState('');
  const [vDigest, setVDigest] = useState('');
  const [vRef, setVRef] = useState('');
  const [chain, setChain] = useState<Record<string, AssetVersion[]>>({});
  const [openChain, setOpenChain] = useState<string | null>(null);
  const [shareTo, setShareTo] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [docs, setDocs] = useState<DocumentSummary[] | null>(null);
  const [docInstance, setDocInstance] = useState<string | null>(null);

  const reload = useCallback(() => {
    void (async () => {
      if (IS_WEB) return; // P3: a linked browser reads the mirror instead
      try { setAssets(await personalSpace.listAssets()); setSummary(await personalSpace.summary()); }
      catch (e) { setError((e as Error).message); }
      // Documents live on the organization's server (same as the web app).
      const o = currentOrg.get() ?? (await knownOrgs())[0]?.url ?? null;
      if (o) {
        try {
          const s = await openOrg(o);
          setDocInstance(o);
          setDocs((await s.api.documents(await s.token())).documents);
        } catch { setDocs(null); }
      } else { setDocInstance(null); setDocs(null); }
    })();
  }, []);
  useFocusEffect(reload);

  // P3: a linked browser reads the assets mirrored on its instance.
  if (IS_WEB) return <WebPersonal />;

  const add = async () => {
    setBusy(true); setError(null); setMessage(null);
    try {
      // A link is 'external'; anything else is treated as a local file path.
      const kind = /^https?:/i.test(ref.trim()) ? ('external' as const) : ('file' as const);
      // Giving a digest pins the content: the asset is bound to those bytes (D-21).
      const d = digest.trim();
      await personalSpace.createAsset({
        kind, name: name.trim(), contentRef: ref.trim(),
        ...(d ? { contentDigest: d, binding: 'pinned' as const } : {}),
      });
      setName(''); setRef(''); setDigest(''); reload();
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };

  /** Show an asset's version chain (loaded on demand). */
  const showVersions = async (asset: Asset) => {
    setError(null);
    if (openChain === asset.uuid) { setOpenChain(null); return; }
    setOpenChain(asset.uuid);
    try {
      const versions = await personalSpace.versions(asset.uuid);
      setChain((m) => ({ ...m, [asset.uuid]: versions }));
    } catch (e) { setError((e as Error).message); }
  };

  /**
   * Record a new version: the content changed, so this link supersedes the current
   * one. The old version keeps its own attestation (D-21).
   */
  const newVersion = async (asset: Asset) => {
    setBusy(true); setError(null); setMessage(null);
    try {
      const d = vDigest.trim();
      const r = vRef.trim();
      const v = await personalSpace.addVersion(asset.uuid, {
        ...(r ? { contentRef: r } : {}),
        ...(d ? { contentDigest: d, binding: 'pinned' as const } : {}),
      });
      setVRef(''); setVDigest('');
      setChain((m) => ({ ...m, [asset.uuid]: [...(m[asset.uuid] ?? []), v] }));
      setMessage(`Version ${v.version} recorded.`);
      reload();
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };

  const share = async (asset: Asset) => {
    if (!shareTo.trim()) { setError('Enter the DID of the person to share with.'); return; }
    setError(null);
    try { await personalSpace.grant(asset.uuid, 'connection', shareTo.trim()); setShareTo(''); reload(); }
    catch (e) { setError((e as Error).message); }
  };

  const unshare = async (asset: Asset) => {
    if (!shareTo.trim()) { setError('Enter the DID to stop sharing with.'); return; }
    setError(null);
    try { await personalSpace.revoke(asset.uuid, 'connection', shareTo.trim()); reload(); }
    catch (e) { setError((e as Error).message); }
  };

  /**
   * Attest an asset with the person's own identity: a self-issued signature
   * credential over the asset's descriptor (no community, no membership).
   */
  const attest = async (asset: Asset) => {
    setBusy(true); setError(null); setMessage(null);
    try {
      const out = await personalSpace.attest(asset.uuid);
      setMessage(out.signedDigest
        ? `Attested with your own identity — signed digest ${out.signedDigest.slice(0, 24)}…`
        : 'Attested with your own identity.');
      reload();
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };

  return (
    <Screen title="My Personal Space" onBack={() => router.replace('/spaces')}>
      <Body muted>Your own space on this device: assets tagged with your identity, kept here — not on any server. You decide what to share.</Body>
      {summary ? <Body muted>{summary.assets} asset{summary.assets === 1 ? '' : 's'} · {summary.shared} shared</Body> : null}

      <SkillsSection />

      <SectionTitle>Add an asset</SectionTitle>
      <Field label="Name" value={name} onChangeText={setName} />
      <Field label="Where it lives (a file path or a link)" value={ref} onChangeText={setRef} autoCapitalize="none" autoCorrect={false} />
      <Field label="Content digest (optional — pins the content)" value={digest} onChangeText={setDigest} autoCapitalize="none" autoCorrect={false} placeholder="sha256:…" />
      <ErrorText error={error} />
      {message ? <Body muted>{message}</Body> : null}
      <Button label="Add to my Personal Space" onPress={add} busy={busy} disabled={!name.trim() || !ref.trim()} />

      <SectionTitle>Your assets</SectionTitle>
      {assets.length === 0 ? <Body muted>Nothing here yet.</Body> : null}
      {assets.length > 0
        ? <Field label="Share with (a connection's identity address)" value={shareTo} onChangeText={setShareTo} autoCapitalize="none" autoCorrect={false} placeholder="did:…" />
        : null}
      {assets.map((a) => (
        <Card key={a.uuid}>
          <Text style={{ color: t.fg, fontSize: 16, fontWeight: '600' }}>{a.name}</Text>
          <Text style={{ color: t.muted, fontSize: 12 }} selectable>{a.kind} · {a.contentRef}</Text>
          <Text style={{ color: t.muted, fontSize: 12 }}>
            version {a.version} · {a.binding === 'pinned' ? 'pinned to a digest' : 'a live reference'}
          </Text>
          {a.attestationUuid
            ? <Text style={{ color: t.muted, fontSize: 12 }}>attested{a.contentDigest ? ` · ${a.contentDigest.slice(0, 24)}…` : ''}</Text>
            : null}
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 16, marginTop: 8 }}>
            <Button label={a.attestationUuid ? 'Attest again' : 'Attest'} kind="link" onPress={() => attest(a)} busy={busy} />
            <Button label="Share" kind="link" onPress={() => share(a)} />
            <Button label="Stop sharing" kind="link" onPress={() => unshare(a)} />
            <Button label="Versions" kind="link" onPress={() => showVersions(a)} />
          </View>
          {openChain === a.uuid ? (
            <View style={{ marginTop: 8 }}>
              {(chain[a.uuid] ?? []).map((v) => (
                <Text key={v.uuid} style={{ color: t.muted, fontSize: 12 }}>
                  v{v.version} · {v.binding === 'pinned' ? 'pinned' : 'reference'}
                  {v.contentDigest ? ` · ${v.contentDigest.slice(0, 20)}…` : ''}
                  {v.attestationUuid ? ' · attested' : ''}{v.note ? ` · ${v.note}` : ''}
                </Text>
              ))}
              <Field label="New version: content digest" value={vDigest} onChangeText={setVDigest} autoCapitalize="none" autoCorrect={false} placeholder="sha256:…" />
              <Field label="…or a new location" value={vRef} onChangeText={setVRef} autoCapitalize="none" autoCorrect={false} />
              <Button label="Record a new version" kind="secondary" onPress={() => newVersion(a)} busy={busy} disabled={!vDigest.trim() && !vRef.trim()} />
              <Body muted style={{ fontSize: 12 }}>
                A new version supersedes the current one; the old version keeps the attestation made against it.
              </Body>
            </View>
          ) : null}
        </Card>
      ))}

      <SectionTitle>Documents</SectionTitle>
      {docInstance ? (
        <>
          <Body muted>Documents live on your organization's server, so they are the same on every device.</Body>
          <Button label="New document" kind="secondary" onPress={() => router.push(`/org/${orgParam(docInstance)}/document/new` as never)} />
          {docs === null ? <Body muted>Loading…</Body> : docs.length === 0 ? <Body muted>No documents yet.</Body> : null}
          {docs?.map((d) => (
            <Row key={d.id} title={d.title} subtitle={`${DOCUMENT_TYPE_LABELS[d.docType]} · v${d.version}`}
              onPress={() => router.push(`/org/${orgParam(docInstance)}/document/${d.id}` as never)} />
          ))}
        </>
      ) : (
        <Body muted>Connect to an organization to write documents — they live on its server.</Body>
      )}
    </Screen>
  );
}

function WebPersonal() {
  const t = useTheme();
  const router = useRouter();
  const [assets, setAssets] = useState<Array<{ id: string; kind: string; name: string; contentRef: string; contentDigest: string | null; binding: string; version: number }> | null>(null);
  const [docs, setDocs] = useState<DocumentSummary[] | null>(null);
  const [aName, setAName] = useState('');
  const [aRef, setARef] = useState('');
  const [error, setError] = useState<string | null>(null);
  const reload = useCallback(async () => {
    try {
      const c = await browserClient();
      const tok = await c.accessToken();
      setAssets((await c.api.myAssets(tok)).assets);
      setDocs((await c.api.documents(tok)).documents);
    } catch (e) { setError((e as Error).message); }
  }, []);
  useFocusEffect(useCallback(() => { void reload(); }, [reload]));

  const addAsset = async () => {
    if (!aName.trim() || !aRef.trim()) return;
    setError(null);
    try {
      const c = await browserClient();
      await c.api.createMyAsset(await c.accessToken(), { name: aName.trim(), contentRef: aRef.trim(), kind: /^https?:/i.test(aRef.trim()) ? 'external' : 'file' });
      setAName(''); setARef('');
      await reload();
    } catch (e) { setError((e as Error).message); }
  };

  const base = `/org/${orgParam(WEB_INSTANCE)}`;
  return (
    <Screen title="My Personal Space" onBack={() => router.replace('/spaces')}>
      <ErrorText error={error} />

      <WebSkills />

      <SectionTitle>Assets</SectionTitle>
      <Body muted>Created on your phone (and mirrored here) or added as a link below.</Body>
      <Field label="Name" value={aName} onChangeText={setAName} />
      <Field label="Where it lives (a link or file path)" value={aRef} onChangeText={setARef} autoCapitalize="none" autoCorrect={false} />
      <Button label="Add asset" kind="secondary" onPress={addAsset} disabled={!aName.trim() || !aRef.trim()} />
      {assets === null ? <Body muted>Loading…</Body> : assets.length === 0 ? <Body muted>No assets yet.</Body> : null}
      {assets?.map((a) => (
        <Card key={a.id}>
          <Text style={{ color: t.fg, fontSize: 16, fontWeight: '600' }}>{a.name}</Text>
          <Text style={{ color: t.muted, fontSize: 12 }} selectable>{a.kind} · {a.contentRef}</Text>
          <Text style={{ color: t.muted, fontSize: 12 }}>version {a.version} · {a.binding === 'pinned' ? 'pinned to a digest' : 'a live reference'}{a.contentDigest ? ` · ${a.contentDigest.slice(0, 24)}…` : ''}</Text>
        </Card>
      ))}

      <SectionTitle>Documents</SectionTitle>
      <Body muted>Write and edit documents in your own space, with a record of every change.</Body>
      <Button label="New document" kind="secondary" onPress={() => router.push(`${base}/document/new` as never)} />
      {docs === null ? <Body muted>Loading…</Body> : docs.length === 0 ? <Body muted>No documents yet.</Body> : null}
      {docs?.map((d) => (
        <Row key={d.id} title={d.title} subtitle={`${DOCUMENT_TYPE_LABELS[d.docType]} · v${d.version}`}
          onPress={() => router.push(`${base}/document/${d.id}` as never)} />
      ))}
    </Screen>
  );
}
