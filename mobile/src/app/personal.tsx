/** The device's PersonalSpace: your own assets, kept on this device (P3a). */
import { useCallback, useState } from 'react';
import { Text, View } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { Body, Button, Card, ErrorText, Field, Screen, SectionTitle, useTheme } from '../ui';
import { personalSpace, type Asset } from '../personal-space';

export default function Personal() {
  const t = useTheme();
  const [assets, setAssets] = useState<Asset[]>([]);
  const [summary, setSummary] = useState<{ spaces: number; assets: number; shared: number } | null>(null);
  const [name, setName] = useState('');
  const [ref, setRef] = useState('');
  const [shareTo, setShareTo] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const reload = useCallback(() => {
    void (async () => {
      try { setAssets(await personalSpace.listAssets()); setSummary(await personalSpace.summary()); }
      catch (e) { setError((e as Error).message); }
    })();
  }, []);
  useFocusEffect(reload);

  const add = async () => {
    setBusy(true); setError(null);
    try {
      // A link is 'external'; anything else is treated as a local file path.
      const kind = /^https?:/i.test(ref.trim()) ? ('external' as const) : ('file' as const);
      await personalSpace.createAsset({ kind, name: name.trim(), contentRef: ref.trim() });
      setName(''); setRef(''); reload();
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
    <Screen title="PersonalSpace">
      <Body muted>Your own space on this device: assets tagged with your identity, kept here — not on any server. You decide what to share.</Body>
      {summary ? <Body muted>{summary.assets} asset{summary.assets === 1 ? '' : 's'} · {summary.shared} shared</Body> : null}

      <SectionTitle>Add an asset</SectionTitle>
      <Field label="Name" value={name} onChangeText={setName} />
      <Field label="Where it lives (a file path or a link)" value={ref} onChangeText={setRef} autoCapitalize="none" autoCorrect={false} />
      <ErrorText error={error} />
      {message ? <Body muted>{message}</Body> : null}
      <Button label="Add to my PersonalSpace" onPress={add} busy={busy} disabled={!name.trim() || !ref.trim()} />

      <SectionTitle>Your assets</SectionTitle>
      {assets.length === 0 ? <Body muted>Nothing here yet.</Body> : null}
      {assets.length > 0
        ? <Field label="Share with (a connection's DID)" value={shareTo} onChangeText={setShareTo} autoCapitalize="none" autoCorrect={false} placeholder="did:scid:vh:1:…" />
        : null}
      {assets.map((a) => (
        <Card key={a.uuid}>
          <Text style={{ color: t.fg, fontSize: 16, fontWeight: '600' }}>{a.name}</Text>
          <Text style={{ color: t.muted, fontSize: 12 }} selectable>{a.kind} · {a.contentRef}</Text>
          {a.attestationUuid
            ? <Text style={{ color: t.muted, fontSize: 12 }}>attested{a.contentDigest ? ` · ${a.contentDigest.slice(0, 24)}…` : ''}</Text>
            : null}
          <View style={{ flexDirection: 'row', gap: 16, marginTop: 8 }}>
            <Button label={a.attestationUuid ? 'Attest again' : 'Attest'} kind="link" onPress={() => attest(a)} busy={busy} />
            <Button label="Share" kind="link" onPress={() => share(a)} />
            <Button label="Stop sharing" kind="link" onPress={() => unshare(a)} />
          </View>
        </Card>
      ))}
    </Screen>
  );
}
