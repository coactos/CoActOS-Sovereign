/**
 * The Personal Space: the person's own documents, skills and assets, kept on this device (P3a) and
 * belonging to no organization. Selected in the pull-down at the top; `?back=1` opens it
 * on top of another screen without changing what is selected.
 */
import { useCallback, useState } from 'react';
import { Text, View } from 'react-native';
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { Actions, Body, Button, Card, ErrorText, Field, Screen, SectionTitle, useTheme } from '../ui';
import { personalSpace, type Asset, type AssetVersion } from '../personal-space';
import { IS_WEB, knownOrgs, orgParam, WEB_INSTANCE } from '../session';
import { PERSONAL_PLACE } from '../place';
import { TabScreen } from '../tabs';
import { currentOrg } from '../shell-client';
import { BackupSection } from '../backup-section';
import { DocumentsSection } from '../documents-section';
import { OwnAgentsSection } from '../own-agents-section';
import { ProfileChoice } from '../profile-choice';
import { SkillsSection } from '../skills-section';

export default function Personal() {
  const t = useTheme();
  const router = useRouter();
  const { back } = useLocalSearchParams<{ back?: string }>();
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
  const [orgs, setOrgs] = useState<Array<{ url: string; orgName: string }>>([]);

  const reload = useCallback(() => {
    if (IS_WEB) return;
    if (!back) currentOrg.set(PERSONAL_PLACE);
    void (async () => {
      try { setAssets(await personalSpace.listAssets()); setSummary(await personalSpace.summary()); }
      catch (e) { setError((e as Error).message); }
      try { setOrgs(await knownOrgs()); } catch { setOrgs([]); }
    })();
  }, [back]);
  useFocusEffect(reload);

  if (IS_WEB) return <NoPersonalSpaceHere />;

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

  const content = (
    <>
      <Body muted>Your own space, separate from every organization. Your documents and assets stay on this phone. Your skills and profiles are kept here too; each organization you join gets the skills you do not hide from it and the one profile you choose.</Body>
      {summary ? <Body muted>{summary.assets} asset{summary.assets === 1 ? '' : 's'} · {summary.shared} shared</Body> : null}

      <BackupSection />

      <DocumentsSection orgs={orgs} />

      <SkillsSection />

      <OwnAgentsSection orgs={orgs} />

      <SectionTitle>Your profile in each organization</SectionTitle>
      <Body muted>Each organization gets one of your profiles, with only the details you share. A new one starts with your default.</Body>
      {orgs.length === 0 ? <Button label="Edit my profiles" kind="secondary" onPress={() => router.push('/profile' as never)} /> : null}
      {orgs.map((o) => <ProfileChoice key={o.url} org={o.url} orgName={o.orgName} />)}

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
          <Text style={{ color: t.muted, fontSize: 14 }} selectable>{a.kind} · {a.contentRef}</Text>
          <Text style={{ color: t.muted, fontSize: 14 }}>
            version {a.version} · {a.binding === 'pinned' ? 'pinned to a digest' : 'a live reference'}
          </Text>
          {a.attestationUuid
            ? <Text style={{ color: t.muted, fontSize: 14 }}>attested{a.contentDigest ? ` · ${a.contentDigest.slice(0, 24)}…` : ''}</Text>
            : null}
          <Actions>
            <Button label={a.attestationUuid ? 'Attest again' : 'Attest'} kind="link" onPress={() => attest(a)} busy={busy} />
            <Button label="Share" kind="link" onPress={() => share(a)} />
            <Button label="Stop sharing" kind="link" onPress={() => unshare(a)} />
            <Button label="Versions" kind="link" onPress={() => showVersions(a)} />
          </Actions>
          {openChain === a.uuid ? (
            <View style={{ marginTop: 8 }}>
              {(chain[a.uuid] ?? []).map((v) => (
                <Text key={v.uuid} style={{ color: t.muted, fontSize: 14 }}>
                  v{v.version} · {v.binding === 'pinned' ? 'pinned' : 'reference'}
                  {v.contentDigest ? ` · ${v.contentDigest.slice(0, 20)}…` : ''}
                  {v.attestationUuid ? ' · attested' : ''}{v.note ? ` · ${v.note}` : ''}
                </Text>
              ))}
              <Field label="New version: content digest" value={vDigest} onChangeText={setVDigest} autoCapitalize="none" autoCorrect={false} placeholder="sha256:…" />
              <Field label="…or a new location" value={vRef} onChangeText={setVRef} autoCapitalize="none" autoCorrect={false} />
              <Button label="Record a new version" kind="secondary" onPress={() => newVersion(a)} busy={busy} disabled={!vDigest.trim() && !vRef.trim()} />
              <Body muted style={{ fontSize: 14 }}>
                A new version supersedes the current one; the old version keeps the attestation made against it.
              </Body>
            </View>
          ) : null}
        </Card>
      ))}
    </>
  );
  return back
    ? <Screen title="My Personal Space" onBack={() => router.back()}>{content}</Screen>
    : <TabScreen active="lobby" title="My Personal Space">{content}</TabScreen>;
}

/** A linked browser holds nothing of the person's own, so there is no Personal Space to show in it. */
function NoPersonalSpaceHere() {
  const router = useRouter();
  const base = `/org/${orgParam(WEB_INSTANCE)}`;
  return (
    <Screen title="My Personal Space" onBack={() => router.replace('/spaces')}>
      <Body>Your Personal Space is on your phone, not on this organization’s site.</Body>
      <Body muted>Open the CoActOS app and choose My Personal Space from the list at the top. From this browser you can still open what this organization holds for you:</Body>
      <Button label="Documents an earlier version kept here" kind="secondary" onPress={() => router.push(`${base}/documents` as never)} />
      <Button label="My profile here" kind="secondary" onPress={() => router.push(`${base}/my-profile` as never)} />
      <Button label="My skills here" kind="secondary" onPress={() => router.push(`${base}/skills` as never)} />
    </Screen>
  );
}
