/** Organization home: your membership, your display name here, and (admins) invitations. */
import { useState } from 'react';
import { Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import * as Clipboard from 'expo-clipboard';
import { SvgXml } from 'react-native-svg';
import QRCode from 'qrcode';
import type { InviteCreated } from '@coactos/client-core';
import { useOrg } from '../../../org-context';
import { IS_WEB, orgParam } from '../../../session';
import { Body, Button, Card, ErrorText, Field, Screen, shortDid, useTheme } from '../../../ui';

export default function OrgHome() {
  const t = useTheme();
  const router = useRouter();
  const { session, me, error, reload } = useOrg();
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState('');
  const [invite, setInvite] = useState<(InviteCreated & { svg: string }) | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const base = session ? `/org/${orgParam(session.instance)}` : '';

  const saveName = async () => {
    if (!session) return;
    setBusy(true);
    setActionError(null);
    try {
      await session.api.updateProfile(await session.token(), { displayName: name });
      setEditing(false);
      await reload();
    } catch (e) {
      setActionError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const createInvite = async () => {
    if (!session) return;
    setBusy(true);
    setActionError(null);
    try {
      const created = await session.api.createInvite(await session.token(), { maxUses: 10, expiresInDays: 7 });
      setInvite({ ...created, svg: await QRCode.toString(created.joinUrl, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' }) });
    } catch (e) {
      setActionError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen title={me?.org.name ?? 'Organization'} onBack={IS_WEB ? undefined : () => router.replace('/home')}>
      {session ? <Body muted>{new URL(session.instance).host}</Body> : null}
      <ErrorText error={error} />
      {me ? (
        <Card>
          {editing ? (
            <>
              <Field label="Your name in this organization" value={name} onChangeText={setName} autoFocus maxLength={80} />
              <View style={{ flexDirection: 'row', gap: 12 }}>
                <View style={{ flex: 1 }}><Button label="Save" onPress={saveName} busy={busy} disabled={!name.trim()} /></View>
                <View style={{ flex: 1 }}><Button label="Cancel" kind="secondary" onPress={() => setEditing(false)} /></View>
              </View>
            </>
          ) : (
            <>
              <Text style={{ color: t.fg, fontSize: 17, fontWeight: '600' }}>{me.displayName}</Text>
              <Text style={{ color: t.muted, fontSize: 13, marginTop: 2 }}>
                {me.isOrgAdmin ? 'Organization admin' : 'Member'} · since {new Date(me.joinedAt).toLocaleDateString()}
                {me.signedInWith === 'linked-browser' ? ' · signed in through your phone' : ''}
              </Text>
              <Text style={{ color: t.muted, fontSize: 12, marginTop: 6 }} selectable>{shortDid(me.did)}</Text>
              <Button label="Change my name here" kind="link" onPress={() => { setName(me.displayName); setEditing(true); }} />
            </>
          )}
        </Card>
      ) : null}
      <ErrorText error={actionError} />
      <Button label="Members" kind="secondary" onPress={() => router.push(`${base}/members` as never)} />
      <Button label={IS_WEB ? 'This browser' : 'Signed-in computers'} kind="secondary" onPress={() => router.push(`${base}/devices` as never)} />
      {me?.isOrgAdmin ? (
        invite ? (
          <Card>
            <Text style={{ color: t.fg, fontWeight: '600', marginBottom: 8 }}>
              Invitation (up to {invite.maxUses} people, until {new Date(invite.expiresAt).toLocaleDateString()})
            </Text>
            <View style={{ backgroundColor: '#fff', padding: 8, borderRadius: 8, alignSelf: 'center' }}>
              <SvgXml xml={invite.svg} width={220} height={220} />
            </View>
            <Body muted style={{ marginTop: 8, textAlign: 'center' }}>People scan this with the CoActOS app on their phone.</Body>
            <Button label="Copy invitation link" kind="secondary" onPress={() => void Clipboard.setStringAsync(invite.joinUrl)} />
          </Card>
        ) : (
          <Button label="Invite people" onPress={createInvite} busy={busy} />
        )
      ) : null}
    </Screen>
  );
}
