/** One of the person's own links: a name, and where the thing itself is. `new` saves one. */
import { useCallback, useState } from 'react';
import { Linking, Text, View } from 'react-native';
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { useBack } from '../../go-back';
import { Share } from '@capacitor/share';
import { personalSpace, type Asset, type AssetVersion } from '../../personal-space';
import { typedAddress, webAddress } from '../../own-link';
import { IS_WEB } from '../../session';
import { SharedIn, placesOf, useShares } from '../../shared-in';
import { syncShares } from '../../share-sync';
import { Body, Button, Card, ErrorText, Field, Fold, Note, Screen, useTheme } from '../../ui';

/** The phone keeps these times in seconds. */
const day = (at: number) => new Date(at * 1000).toLocaleDateString();

export default function MyLink() {
  const t = useTheme();
  const router = useRouter();
  const back = useBack('/personal');
  const { id } = useLocalSearchParams<{ id: string }>();
  const isNew = id === 'new';
  const { shares, load: loadShares } = useShares('link', id);
  const [link, setLink] = useState<Asset | null>(null);
  const [versions, setVersions] = useState<AssetVersion[]>([]);
  const [name, setName] = useState('');
  const [where, setWhere] = useState('');
  const [digest, setDigest] = useState('');
  const [moving, setMoving] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (IS_WEB || isNew) return;
    const found = (await personalSpace.listAssets()).find((a) => a.uuid === id);
    if (!found) throw new Error('This link is not on this phone.');
    setLink(found);
    setVersions(await personalSpace.versions(id));
  }, [id, isNew]);
  useFocusEffect(useCallback(() => { load().catch((e: Error) => setError(e.message)); }, [load]));

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true); setError(null); setMessage(null);
    try { await fn(); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };
  const address = typedAddress(where);
  // A fingerprint (digest) binds the link to exactly those bytes (D-21).
  const pinned = digest.trim() ? { contentDigest: digest.trim(), binding: 'pinned' as const } : {};
  const save = () => run(async () => {
    await personalSpace.createAsset({ kind: webAddress(address) ? 'external' : 'file', name: name.trim(), contentRef: address, ...pinned });
    router.back();
  });
  const move = () => run(async () => {
    if (name.trim() !== link!.name) await personalSpace.rename(id, name);
    const moved = address !== link!.contentRef;
    if (moved || digest.trim()) {
      await personalSpace.addVersion(id, {
        // The fingerprint was of what was in the old place.
        ...(moved ? { contentRef: address, contentDigest: null, binding: 'reference' as const } : {}), ...pinned,
      });
    }
    setDigest(''); setMoving(false);
    await load();
    await syncShares();
    await loadShares();
  });
  const send = () => run(async () => {
    try { await Share.share({ title: link!.name, text: link!.name, url: webAddress(link!.contentRef)! }); }
    catch (e) { if (!/cancel/i.test((e as Error).message)) throw e; }
  });
  const sign = () => run(async () => { await personalSpace.attest(id); await load(); setMessage('Signed with your identity.'); });

  const place = <Field label="Where it is" hint="A web address, or a few words about where you keep it." value={where} onChangeText={setWhere} autoCapitalize="none" autoCorrect={false} keyboardType="url" placeholder="https://…" />;
  const fingerprint = <Field label="Fingerprint of the content (optional)" hint="For a file that must stay exactly as it is." value={digest} onChangeText={setDigest} autoCapitalize="none" autoCorrect={false} placeholder="sha256:…" />;
  if (IS_WEB) return <Screen title="My link" onBack={back}><Body>Your links are on your phone. Open them in the CoActOS app.</Body></Screen>;
  if (isNew) {
    return (
      <Screen title="Save a link" onBack={back}>
        <Field label="Name" value={name} onChangeText={setName} maxLength={200} />
        {place}
        <Fold title="More">{fingerprint}</Fold>
        <ErrorText error={error} />
        <Button label="Save" onPress={() => void save()} busy={busy} disabled={!name.trim() || !where.trim()} />
      </Screen>
    );
  }
  if (!link) return <Screen title="My link" onBack={back}><ErrorText error={error} /></Screen>;
  const web = webAddress(link.contentRef);
  return (
    <Screen title={link.name} onBack={back}>
      <Card>
        <Text selectable style={{ color: t.fg, fontSize: 16, lineHeight: 23 }}>{link.contentRef}</Text>
        <Note>Saved {day(link.createdAt)}{link.version > 1 ? ` · changed ${day(link.updatedAt)}` : ''}</Note>
        {web ? <Button label="Open" onPress={() => void Linking.openURL(web)} /> : null}
        {web ? <Button label="Send to someone" kind="secondary" busy={busy} onPress={() => void send()} /> : null}
      </Card>
      <ErrorText error={error} />
      {message ? <Body>{message}</Body> : null}
      {moving ? (
        <Card>
          <Field label="Name" value={name} onChangeText={setName} maxLength={200} />
          {place}
          {fingerprint}
          <Body muted>{placesOf(shares) ? `It changes in ${placesOf(shares)} too. The address it had before stays in its history here.` : 'The address it had before stays in its history.'}</Body>
          <Button label="Save" onPress={() => void move()} busy={busy} disabled={!name.trim() || !where.trim()} />
          <Button label="Cancel" kind="secondary" onPress={() => setMoving(false)} />
        </Card>
      ) : removing ? (
        <Card>
          <Body>{`Remove this link?${placesOf(shares) ? ` It is taken back from ${placesOf(shares)} too.` : ''} What it leads to is not touched.`}</Body>
          <Button label="Remove it" kind="danger" busy={busy} onPress={() => void run(async () => { await personalSpace.setStatus(id, 'deleted'); void syncShares(); router.back(); })} />
          <Button label="Keep it" kind="secondary" onPress={() => setRemoving(false)} />
        </Card>
      ) : (
        <>
          <Button label="Change" kind="link" onPress={() => { setName(link.name); setWhere(link.contentRef); setDigest(''); setMoving(true); }} />
          <Button label="Remove" kind="link" onPress={() => setRemoving(true)} />
        </>
      )}
      <SharedIn kind="link" itemUuid={id} shares={shares} reload={loadShares} />
      <Fold title="Proof and history">
        <Body muted>You can sign a link with your identity. That proves later that you recorded it, and that its name and address have not been changed since.</Body>
        <Body>{link.attestationUuid ? 'You signed it as it is now.' : 'You have not signed it as it is now.'}</Body>
        <Button label={link.attestationUuid ? 'Sign again' : 'Sign it'} kind="secondary" busy={busy} onPress={() => void sign()} />
        <View style={{ marginTop: 6 }}>
          {versions.map((v) => (
            <Note key={v.uuid}>{`${day(v.createdAt)} · ${v.contentRef}${v.contentDigest ? ` · ${v.contentDigest.slice(0, 20)}…` : ''}${v.attestationUuid ? ' · signed' : ''}`}</Note>
          ))}
        </View>
      </Fold>
    </Screen>
  );
}
