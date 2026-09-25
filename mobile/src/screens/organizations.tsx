/** Home, joining/setting up via a coactos:// link, and one organization's view. */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { CameraView, useCameraPermissions } from 'expo-camera';
import * as Clipboard from 'expo-clipboard';
import { SvgXml } from 'react-native-svg';
import QRCode from 'qrcode';
import { buildCoactosLink, parseCoactosLink, type CoactosLink, type MemberSummary, type Me, type InviteCreated } from '@coactos/client-core';
import type { VtaSummary } from '@coactos/vta-core';
import { getDevice, type SavedInstance } from '../device';
import { Body, Button, Card, ErrorText, Field, Screen, shortDid, useTheme } from '../ui';

export function HomeScreen({ onAdd, onOpen, onShowPhrase, onDiagnostics }: {
  onAdd: () => void; onOpen: (i: SavedInstance) => void; onShowPhrase: () => void; onDiagnostics: () => void;
}) {
  const t = useTheme();
  const [vta, setVta] = useState<VtaSummary | null>(null);
  const [instances, setInstances] = useState<SavedInstance[]>([]);
  useEffect(() => {
    (async () => {
      const d = await getDevice();
      setVta(await d.vta.getVta());
      setInstances(await d.instances.list());
    })();
  }, []);

  return (
    <Screen title="CoActOS">
      {vta ? (
        <Card>
          <Text style={{ color: t.fg, fontSize: 18, fontWeight: '600' }}>{vta.name}</Text>
          <Text style={{ color: t.muted, fontSize: 12, marginTop: 4 }} selectable>{shortDid(vta.did)}</Text>
        </Card>
      ) : null}
      <Text style={{ color: t.fg, fontSize: 18, fontWeight: '600', marginVertical: 8 }}>Your organizations</Text>
      {instances.length === 0 ? <Body muted>You haven’t joined an organization yet. Scan an invitation or setup code to begin.</Body> : null}
      {instances.map((i) => (
        <Pressable key={i.url} onPress={() => onOpen(i)} accessibilityRole="button">
          <Card>
            <Text style={{ color: t.fg, fontSize: 16, fontWeight: '600' }}>{i.orgName}</Text>
            <Text style={{ color: t.muted, fontSize: 13 }}>{new URL(i.url).host}{i.role === 'founding_admin' ? ' · founding admin' : ''}</Text>
          </Card>
        </Pressable>
      ))}
      <Button label="Join or set up an organization" onPress={onAdd} />
      <View style={{ marginTop: 24 }}>
        <Button label="Show my recovery phrase" kind="link" onPress={onShowPhrase} />
        <Button label="Diagnostics" kind="link" onPress={onDiagnostics} />
      </View>
    </Screen>
  );
}

/** Scan a QR code (or paste a link), preview it, then join / set up. */
export function AddOrganizationScreen({ onBack, onDone, initialLink }: { onBack: () => void; onDone: () => void; initialLink?: string }) {
  const [permission, requestPermission] = useCameraPermissions();
  const [scanning, setScanning] = useState(false);
  const [raw, setRaw] = useState(initialLink ?? '');
  const [link, setLink] = useState<CoactosLink | null>(null);
  const [orgName, setOrgName] = useState<string | null>(null);
  const [displayName, setDisplayName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const handled = useRef(false);

  const inspect = useCallback(async (value: string) => {
    setError(null);
    setScanning(false);
    handled.current = true;
    try {
      const l = parseCoactosLink(value);
      const d = await getDevice();
      const api = d.client.client(l.instance);
      const name = l.kind === 'setup' ? (await api.setupChallenge(l.token)).orgName : (await api.inviteInfo(l.token)).orgName;
      setLink(l);
      setOrgName(name);
      setDisplayName((await d.vta.getVta())?.name ?? '');
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);

  useEffect(() => { if (initialLink) void inspect(initialLink); }, [initialLink, inspect]);

  const confirm = async () => {
    if (!link) return;
    setBusy(true);
    setError(null);
    try {
      const d = await getDevice();
      const joined = await d.client.useLink(buildCoactosLink(link), displayName);
      await d.instances.save({ url: joined.instance, orgName: joined.orgName, role: joined.role });
      onDone();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  if (link && orgName) {
    return (
      <Screen title={link.kind === 'setup' ? 'Set up organization' : 'Join organization'} onBack={() => { setLink(null); setOrgName(null); }}>
        <Card>
          <Body style={{ fontWeight: '600', marginBottom: 4 }}>{orgName}</Body>
          <Body muted style={{ marginBottom: 0 }}>{new URL(link.instance).host}</Body>
        </Card>
        <Body muted>
          {link.kind === 'setup'
            ? 'You will become this organization’s founding admin. Your identity stays on this phone; the organization only receives your public keys.'
            : 'The organization will receive your public keys and a delegation that lets CoActOS act for your identity here. Nothing else leaves this phone.'}
        </Body>
        <Field label="Your name in this organization" value={displayName} onChangeText={setDisplayName} autoCapitalize="words" maxLength={80} />
        <ErrorText error={error} />
        <Button label={link.kind === 'setup' ? 'Set up and become admin' : 'Join'} onPress={confirm} busy={busy} disabled={!displayName.trim()} />
      </Screen>
    );
  }

  return (
    <Screen title="Add an organization" onBack={onBack}>
      {scanning && permission?.granted ? (
        <View style={{ height: 320, borderRadius: 12, overflow: 'hidden', marginBottom: 12 }}>
          <CameraView
            style={{ flex: 1 }}
            facing="back"
            barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
            onBarcodeScanned={({ data }) => { if (!handled.current) void inspect(data); }}
          />
        </View>
      ) : (
        <Button
          label="Scan a QR code"
          onPress={async () => {
            const p = permission?.granted ? permission : await requestPermission();
            if (p.granted) { handled.current = false; setScanning(true); }
            else setError('Camera access is off. You can paste the link instead.');
          }}
        />
      )}
      <Body muted style={{ marginTop: 16 }}>Or paste the link you were sent:</Body>
      <Field label="Invitation or setup link" value={raw} onChangeText={setRaw} autoCapitalize="none" autoCorrect={false} placeholder="coactos://join?…" />
      <ErrorText error={error} />
      <Button label="Continue" kind="secondary" onPress={() => void inspect(raw)} disabled={!raw.trim()} />
    </Screen>
  );
}

export function OrganizationScreen({ instance, onBack }: { instance: SavedInstance; onBack: () => void }) {
  const t = useTheme();
  const [me, setMe] = useState<Me | null>(null);
  const [members, setMembers] = useState<MemberSummary[]>([]);
  const [invite, setInvite] = useState<(InviteCreated & { svg: string }) | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const d = await getDevice();
      const api = d.client.client(instance.url);
      const token = await d.client.accessToken(instance.url);
      setMe(await api.me(token));
      setMembers((await api.members(token)).members);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [instance.url]);
  useEffect(() => { void load(); }, [load]);

  const createInvite = async () => {
    setBusy(true);
    setError(null);
    try {
      const d = await getDevice();
      const created = await d.client.client(instance.url).createInvite(await d.client.accessToken(instance.url), { maxUses: 10, expiresInDays: 7 });
      setInvite({ ...created, svg: await QRCode.toString(created.joinUrl, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' }) });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen title={instance.orgName} onBack={onBack}>
      <Body muted>{new URL(instance.url).host}</Body>
      <ErrorText error={error} />
      {me ? (
        <Card>
          <Text style={{ color: t.fg, fontWeight: '600' }}>Signed in as {me.displayName}</Text>
          <Text style={{ color: t.muted, fontSize: 13 }}>{me.isOrgAdmin ? 'Organization admin' : 'Member'} · since {new Date(me.joinedAt).toLocaleDateString()}</Text>
        </Card>
      ) : null}
      <Text style={{ color: t.fg, fontSize: 18, fontWeight: '600', marginVertical: 8 }}>Members ({members.length})</Text>
      {members.map((m) => (
        <View key={m.did} style={{ paddingVertical: 8, borderBottomWidth: 0.5, borderColor: t.border }}>
          <Text style={{ color: t.fg }}>{m.displayName}{m.isOrgAdmin ? '  · admin' : ''}</Text>
          <Text style={{ color: t.muted, fontSize: 12 }}>{shortDid(m.did)}</Text>
        </View>
      ))}
      {me?.isOrgAdmin ? (
        invite ? (
          <Card>
            <Text style={{ color: t.fg, fontWeight: '600', marginBottom: 8 }}>Invitation (up to {invite.maxUses} people, until {new Date(invite.expiresAt).toLocaleDateString()})</Text>
            <View style={{ backgroundColor: '#fff', padding: 8, borderRadius: 8, alignSelf: 'center' }}>
              <SvgXml xml={invite.svg} width={220} height={220} />
            </View>
            <Button label="Copy invitation link" kind="secondary" onPress={() => void Clipboard.setStringAsync(invite.joinUrl)} />
          </Card>
        ) : (
          <Button label="Invite people" onPress={createInvite} busy={busy} />
        )
      ) : null}
      <Button label="Refresh" kind="link" onPress={() => void load()} />
    </Screen>
  );
}
