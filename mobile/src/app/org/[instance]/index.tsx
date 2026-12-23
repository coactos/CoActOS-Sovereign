/** Organization home: your membership, your display name here, and (admins) invitations. */
import { useCallback, useState } from 'react';
import { Text, View } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import * as Clipboard from 'expo-clipboard';
import { SvgXml } from 'react-native-svg';
import QRCode from 'qrcode';
import type { InviteCreated } from '@coactos/client-core';
import { useOrg } from '../../../org-context';
import { IS_WEB, browserClient, orgParam } from '../../../session';
import { getDevice } from '../../../device';
import { currentOrg } from '../../../shell-client';
import { useLoad } from '../../../use-load';
import { Body, Button, Card, ErrorText, Field, Screen, SectionTitle, shortDid, useTheme } from '../../../ui';
import { AgreementsIcon, BellIcon, MeetingsIcon, PencilIcon, ProfileIcon, RolesIcon } from '../../../icons';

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
  const conversations = useLoad((s, tok) => s.api.conversations(tok).catch(() => ({ conversations: [] })), []);
  const applications = useLoad((s, tok) => s.api.orgJoinRequests(tok).catch(() => ({ requests: [] })), []);
  const unread = (conversations.data?.conversations ?? []).reduce((n, c) => n + c.unread, 0);
  const [credentials, setCredentials] = useState<{ held: number; revoked: number } | null>(null);

  // Phone: keep this organization's membership credentials in the identity's own store. Runs on every focus.
  const keepCredentials = useCallback(() => {
    if (IS_WEB || !session) return;
    void getDevice().then((d) => d.client.syncCredentials(session.instance)).then(setCredentials).catch(() => {});
  }, [session]);
  useFocusEffect(useCallback(() => {
    // Opening (or having just joined) an organization selects it, so the way back is its Lobby.
    if (!IS_WEB && session) currentOrg.set(session.instance);
    keepCredentials();
  }, [keepCredentials, session]));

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
    <Screen title={me?.org.name ?? 'Organization'} onBack={() => router.replace('/spaces')}>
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
              <Button label="Change my name here" icon={<PencilIcon color={t.accent} size={16} />} kind="link" onPress={() => { setName(me.displayName); setEditing(true); }} />
              <Button label="My profile here" icon={<ProfileIcon color={t.accent} size={16} />} kind="link" onPress={() => router.push(`${base}/my-profile` as never)} />
            </>
          )}
        </Card>
      ) : null}
      {me?.can['org.invite'] && (applications.data?.requests.length ?? 0) > 0 ? (
        <>
          <SectionTitle>Applications for approval</SectionTitle>
          {applications.data!.requests.map((r) => (
            <Card key={r.id}>
              <Text style={{ color: t.fg, fontWeight: '600' }}>{r.requesterName}</Text>
              {r.meetingRequested ? <Body muted style={{ fontSize: 13 }}>Meeting requested</Body> : null}
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12, marginTop: 8 }}>
                <Button label="Accept" onPress={() => void applications.act((s, tok) => s.api.acceptJoinRequest(tok, r.id))} />
                <Button label="Request a meeting" kind="secondary" onPress={() => void applications.act((s, tok) => s.api.requestJoinMeeting(tok, r.id))} />
                <Button label="Decline" kind="ghost" onPress={() => void applications.act((s, tok) => s.api.declineJoinRequest(tok, r.id))} />
              </View>
            </Card>
          ))}
          <Button label="View all applications" kind="link" onPress={() => router.push(`${base}/join-requests` as never)} />
        </>
      ) : null}
      {credentials ? (
        <Body muted style={{ fontSize: 13 }}>
          {credentials.held} membership{credentials.held === 1 ? '' : 's'} from this organization kept with your identity on this phone
          {credentials.revoked ? ` (${credentials.revoked} revoked)` : ''}.
        </Body>
      ) : null}
      <Button label="Connect to a member" kind="secondary" onPress={() => router.push(`${base}/connect-member` as never)} />
      {unreadNotifications ? (
        <Button label={`${unreadNotifications} new notification${unreadNotifications === 1 ? '' : 's'}`} icon={<BellIcon color={t.onAccent} size={18} />} onPress={() => router.push(`${base}/notifications` as never)} />
      ) : null}
      {toSign.data?.requests.length ? (
        <Card>
          <Text style={{ color: t.fg, fontSize: 17, fontWeight: '600', marginBottom: 4 }}>Waiting for your signature</Text>
          {IS_WEB ? <Body muted style={{ marginBottom: 4 }}>Sign these in the CoActOS app on your phone.</Body> : null}
          {toSign.data.requests.map((r) => (
            <Button key={r.ceremonyId} kind="link" icon={<PencilIcon color={t.accent} size={16} />} label={requestLabel(r)} onPress={() => router.push(`${base}/sign/${r.ceremonyId}` as never)} />
          ))}
        </Card>
      ) : null}
      {agreementsToSign.data?.agreements.length ? (
        <Card>
          <Text style={{ color: t.fg, fontSize: 17, fontWeight: '600', marginBottom: 4 }}>Agreements for you to sign</Text>
          {agreementsToSign.data.agreements.map((a) => (
            <Button key={a.id} kind="link" icon={<AgreementsIcon color={t.accent} size={16} />} label={`${a.title}${a.circleName ? ` · ${a.circleName}` : ''}`} onPress={() => router.push(`${base}/agreement/${a.id}` as never)} />
          ))}
        </Card>
      ) : null}
      {upcoming.data?.occurrences.filter((o) => !o.cancelled).length ? (
        <Card>
          <Text style={{ color: t.fg, fontSize: 17, fontWeight: '600', marginBottom: 4 }}>Coming up</Text>
          {upcoming.data.occurrences.filter((o) => !o.cancelled).slice(0, 4).map((o) => (
            <Button key={`${o.meetingId}${o.occurrenceStart}`} kind="link"
              icon={<MeetingsIcon color={t.accent} size={16} />}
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
              icon={<RolesIcon color={t.accent} size={16} />}
              label={`${r.name}${r.circleName ? ` · ${r.circleName}` : ''}${r.status === 'offered' ? ' — offered to you, tap to answer' : ''}`}
              onPress={() => router.push(`${base}/role/${r.roleId}` as never)} />
          ))}
        </>
      ) : null}
      <ErrorText error={actionError} />
      <Button label={IS_WEB ? 'This browser' : 'Signed-in computers'} kind="secondary" onPress={() => router.push(`${base}/devices` as never)} />
      <Button label="Go to the Lobby" kind="secondary" onPress={() => router.replace('/spaces' as never)} />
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
      {IS_WEB && me?.signedInWith === 'linked-browser' ? (
        <SectionTitle>This computer</SectionTitle>
      ) : null}
      {IS_WEB && me?.signedInWith === 'linked-browser' ? (
        <Button
          label="Sign out this computer"
          kind="link"
          onPress={() => {
            void (async () => {
              try { const c = await browserClient(); await c.unlink(); } catch { /* already gone */ }
              router.replace('/link' as never);
            })();
          }}
        />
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
