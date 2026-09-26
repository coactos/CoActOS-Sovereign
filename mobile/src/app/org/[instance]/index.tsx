/** Organization home: your membership, your display name here, and (admins) invitations. */
import { useEffect, useState } from 'react';
import { Text, View, useWindowDimensions } from 'react-native';
import { useRouter } from 'expo-router';
import * as Clipboard from 'expo-clipboard';
import { SvgXml } from 'react-native-svg';
import QRCode from 'qrcode';
import type { InviteCreated } from '@coactos/client-core';
import { useOrg } from '../../../org-context';
import { IS_WEB, orgParam } from '../../../session';
import { getDevice } from '../../../device';
import { useLoad } from '../../../use-load';
import { Body, Button, Card, ErrorText, Field, Screen, shortDid, useTheme } from '../../../ui';

export default function OrgHome() {
  const t = useTheme();
  const router = useRouter();
  const { session, me, error, reload, unreadNotifications } = useOrg();
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState('');
  const [invite, setInvite] = useState<(InviteCreated & { svg: string }) | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const base = session ? `/org/${orgParam(session.instance)}` : '';
  const myRoles = useLoad((s, tok) => s.api.myRoles(tok), []);
  const toSign = useLoad((s, tok) => s.api.signatureRequests(tok), []);
  const agreementsToSign = useLoad((s, tok) => s.api.agreementsToSign(tok), []);
  const upcoming = useLoad((s, tok) => s.api.meetings(tok, { to: new Date(Date.now() + 14 * 86_400_000).toISOString() }).catch(() => ({ occurrences: [] })), []);
  const connections = useLoad((s, tok) => s.api.pendingConnections(tok).catch(() => ({ sessions: [] })), []);
  const conversations = useLoad((s, tok) => s.api.conversations(tok).catch(() => ({ conversations: [] })), []);
  const unread = (conversations.data?.conversations ?? []).reduce((n, c) => n + c.unread, 0);
  const [credentials, setCredentials] = useState<{ held: number; revoked: number } | null>(null);
  // Laptop-width browsers already have these sections in the sidebar.
  const { width } = useWindowDimensions();
  const hasSidebar = IS_WEB && width >= 900;

  // Phone: keep this organization's membership credentials in the identity's own store.
  useEffect(() => {
    if (IS_WEB || !session) return;
    void getDevice().then((d) => d.client.syncCredentials(session.instance)).then(setCredentials).catch(() => {});
  }, [session]);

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
      {credentials ? (
        <Body muted style={{ fontSize: 13 }}>
          {credentials.held} membership credential{credentials.held === 1 ? '' : 's'} from this organization kept with your identity on this phone
          {credentials.revoked ? ` (${credentials.revoked} revoked)` : ''}.
        </Body>
      ) : null}
      {unreadNotifications ? (
        <Button label={`${unreadNotifications} new notification${unreadNotifications === 1 ? '' : 's'}`} onPress={() => router.push(`${base}/notifications` as never)} />
      ) : null}
      {toSign.data?.requests.length ? (
        <Card>
          <Text style={{ color: t.fg, fontSize: 17, fontWeight: '600', marginBottom: 4 }}>Waiting for your signature</Text>
          {IS_WEB ? <Body muted style={{ marginBottom: 4 }}>Sign these in the CoActOS app on your phone.</Body> : null}
          {toSign.data.requests.map((r) => (
            <Button key={r.ceremonyId} kind="link" label={requestLabel(r)} onPress={() => router.push(`${base}/sign/${r.ceremonyId}` as never)} />
          ))}
        </Card>
      ) : null}
      {agreementsToSign.data?.agreements.length ? (
        <Card>
          <Text style={{ color: t.fg, fontSize: 17, fontWeight: '600', marginBottom: 4 }}>Agreements for you to sign</Text>
          {agreementsToSign.data.agreements.map((a) => (
            <Button key={a.id} kind="link" label={`${a.title}${a.circleName ? ` · ${a.circleName}` : ''}`} onPress={() => router.push(`${base}/agreement/${a.id}` as never)} />
          ))}
        </Card>
      ) : null}
      {connections.data?.sessions.filter((s) => s.you === 'responder' && s.status === 'requested').length ? (
        <Card>
          <Text style={{ color: t.fg, fontSize: 17, fontWeight: '600', marginBottom: 4 }}>People who say you know each other</Text>
          {connections.data.sessions.filter((s) => s.you === 'responder' && s.status === 'requested').map((s) => (
            <Button key={s.id} kind="link" label={`${s.peer?.displayName ?? 'Someone'} — confirm or decline`} onPress={() => router.push(`${base}/connection/${s.id}` as never)} />
          ))}
        </Card>
      ) : null}
      {upcoming.data?.occurrences.filter((o) => !o.cancelled).length ? (
        <Card>
          <Text style={{ color: t.fg, fontSize: 17, fontWeight: '600', marginBottom: 4 }}>Coming up</Text>
          {upcoming.data.occurrences.filter((o) => !o.cancelled).slice(0, 4).map((o) => (
            <Button key={`${o.meetingId}${o.occurrenceStart}`} kind="link"
              label={`${new Date(o.startsAt).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })} · ${o.title}${o.circleName ? ` (${o.circleName})` : ''}`}
              onPress={() => router.push(`${base}/meeting/${o.meetingId}` as never)} />
          ))}
        </Card>
      ) : null}
      {myRoles.data?.roles.length ? (
        <>
          <Text style={{ color: t.fg, fontSize: 18, fontWeight: '600', marginTop: 8, marginBottom: 8 }}>Your roles</Text>
          {myRoles.data.roles.map((r) => (
            <Button key={r.assignmentId} kind="link"
              label={`${r.name}${r.circleName ? ` · ${r.circleName}` : ''}${r.status === 'offered' ? ' — offered to you, tap to answer' : ''}`}
              onPress={() => router.push(`${base}/role/${r.roleId}` as never)} />
          ))}
        </>
      ) : null}
      <ErrorText error={actionError} />
      {hasSidebar ? null : (
        <>
          <Button label="Notifications" kind="secondary" onPress={() => router.push(`${base}/notifications` as never)} />
          <Button label={unread ? `Chat (${unread} new)` : 'Chat'} kind="secondary" onPress={() => router.push(`${base}/chats` as never)} />
          <Button label="Purpose" kind="secondary" onPress={() => router.push(`${base}/purpose` as never)} />
          <Button label="Meetings" kind="secondary" onPress={() => router.push(`${base}/meetings` as never)} />
          <Button label="Decisions" kind="secondary" onPress={() => router.push(`${base}/decisions` as never)} />
          <Button label="Quick votes" kind="secondary" onPress={() => router.push(`${base}/votes` as never)} />
          <Button label="Tensions" kind="secondary" onPress={() => router.push(`${base}/tensions` as never)} />
          <Button label="Agreements" kind="secondary" onPress={() => router.push(`${base}/agreements` as never)} />
          <Button label="Teams & projects" kind="secondary" onPress={() => router.push(`${base}/groups` as never)} />
          <Button label="Roles" kind="secondary" onPress={() => router.push(`${base}/roles` as never)} />
          <Button label="Members" kind="secondary" onPress={() => router.push(`${base}/members` as never)} />
          <Button label="People you know" kind="secondary" onPress={() => router.push(`${base}/connect` as never)} />
          {!IS_WEB ? <Button label="Wallet" kind="secondary" onPress={() => router.push(`${base}/wallet` as never)} /> : null}
          <Button label={IS_WEB ? 'This browser' : 'Signed-in computers'} kind="secondary" onPress={() => router.push(`${base}/devices` as never)} />
          <Button label="Rules" kind="secondary" onPress={() => router.push(`${base}/rules` as never)} />
          <Button label="Metrics" kind="secondary" onPress={() => router.push(`${base}/metrics` as never)} />
          {me?.isOrgAdmin ? <Button label="AI assistant" kind="secondary" onPress={() => router.push(`${base}/ai-settings` as never)} /> : null}
          {me?.isOrgAdmin ? <Button label="Audit log" kind="secondary" onPress={() => router.push(`${base}/audit` as never)} /> : null}
        </>
      )}
      {me?.can['org.invite'] ? (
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

function requestLabel(r: { artifactType: string; intent: string; artifact: Record<string, any> }): string {
  if (r.artifactType === 'role-assignment') {
    return r.intent === 'assign'
      ? `Offer ${r.artifact.role?.name} to ${r.artifact.assignee?.name}`
      : `Accept ${r.artifact.role?.name} (offered by ${r.artifact.assignedBy?.name})`;
  }
  if (r.artifactType === 'agreement') return `Sign the agreement: ${r.artifact.title} (v${r.artifact.version})`;
  if (r.artifactType === 'decision-record') return `Sign the decision record: ${r.artifact.decision?.title}`;
  if (r.artifactType === 'meeting-minutes') return `Sign the minutes: ${r.artifact.meeting?.title}`;
  return `Sign: ${r.artifactType}`;
}
