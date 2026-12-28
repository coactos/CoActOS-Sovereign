/** Your side of one organization: your card, what is waiting for you, what is coming up, and (for those who may) invitations. */
import { useCallback, useState } from 'react';
import { View } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import * as Clipboard from 'expo-clipboard';
import { SvgXml } from 'react-native-svg';
import QRCode from 'qrcode';
import { ADMIN_CHANGE, type InviteCreated } from '@coactos/client-core';
import { changeTitle } from '../../../admin-words';
import { useOrg } from '../../../org-context';
import { IS_WEB, browserClient, orgParam } from '../../../session';
import { getDevice } from '../../../device';
import { currentOrg } from '../../../shell-client';
import { useLoad } from '../../../use-load';
import { requestWords } from '../../../role-words';
import { MemberCard } from '../../../member-card';
import { Actions, Body, Button, Card, ErrorText, Row, Screen, SectionTitle, useTheme } from '../../../ui';
import { AgreementsIcon, AwardIcon, DecisionsIcon, ConnectionsIcon, LinkIcon, MeetingsIcon, PencilIcon, ProfileIcon, RolesIcon } from '../../../icons';

export default function OrgHome() {
  const t = useTheme();
  const router = useRouter();
  const { session, me, error } = useOrg();
  const [copied, setCopied] = useState(false);
  const [invite, setInvite] = useState<(InviteCreated & { svg: string }) | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const base = session ? `/org/${orgParam(session.instance)}` : '';
  const card = useLoad((s, tok) => (me ? s.api.member(tok, me.did) : Promise.resolve(null)), [me?.did]);
  const myRoles = useLoad((s, tok) => s.api.myRoles(tok), []);
  // An organization on an older version has no such requests.
  const roleRequests = useLoad((s, tok) => s.api.roleRequests(tok).catch(() => ({ requests: [] })), []);
  // Changes of admins have a page of their own, below.
  const toSign = useLoad(async (s, tok) => ({ requests: (await s.api.signatureRequests(tok)).requests.filter((r) => r.artifactType !== ADMIN_CHANGE) }), []);
  const adminChanges = useLoad(async (s, tok) => (await s.api.orgAdmins(tok).catch(() => ({ changes: [] }))).changes.filter((c) => c.you.canApprove || c.you.canAccept), []);
  const agreementsToSign = useLoad((s, tok) => s.api.agreementsToSign(tok), []);
  const toAnswer = useLoad(async (s, tok) => {
    const [d, v] = await Promise.all([s.api.decisions(tok).catch(() => ({ decisions: [] })), s.api.votes(tok).catch(() => ({ votes: [] }))]);
    return [
      ...d.decisions.filter((x) => x.answerWanted).map((x) => ({ key: x.id, title: x.title, where: x.circleName, kind: 'Decision', to: `decision/${x.id}` })),
      ...v.votes.filter((x) => x.status === 'open' && x.youCanVote && !x.youVoted).map((x) => ({ key: x.id, title: x.title, where: x.circleName, kind: 'Vote', to: `vote/${x.id}` })),
    ];
  }, []);
  const upcoming = useLoad((s, tok) => s.api.meetings(tok, { to: new Date(Date.now() + 14 * 86_400_000).toISOString() }).catch(() => ({ occurrences: [] })), []);
  const applications = useLoad((s, tok) => s.api.orgJoinRequests(tok).catch(() => ({ requests: [] })), []);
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

  const nothing = !me?.recognition?.waiting && !adminChanges.data?.length && !toAnswer.data?.length && !toSign.data?.requests.length && !agreementsToSign.data?.agreements.length && !applications.data?.requests.length && !roleRequests.data?.requests.length;
  return (
    <Screen title="For you" onBack={() => router.replace('/spaces')}>
      <ErrorText error={error} />
      {me && card.data ? (
        <>
          <MemberCard member={card.data} orgName={me.org.name} />
          <Actions even>
            <Button label="Show my card" onPress={() => router.push(`${base}/my-card` as never)} />
            <Button label="Edit my card" kind="secondary" onPress={() => router.push(`${base}/my-profile` as never)} />
          </Actions>
        </>
      ) : null}

      <SectionTitle>Waiting for you</SectionTitle>
      {nothing && toAnswer.data && toSign.data && agreementsToSign.data ? <Body muted>Nothing right now.</Body> : null}
      {me?.recognition?.waiting ? (
        <Row strong icon={<AwardIcon color={t.accent} />} title="Recognition" subtitle={me.recognition.waiting === 1 ? 'Someone was recognized. Do you agree?' : `${me.recognition.waiting} wait for people to agree`} onPress={() => router.push(`${base}/recognition` as never)} />
      ) : null}
      {toAnswer.data?.map((x) => (
        <Row key={x.key} icon={<DecisionsIcon color={t.accent} size={20} />} title={x.title} subtitle={[x.kind, x.where].filter(Boolean).join(' · ')} onPress={() => router.push(`${base}/${x.to}` as never)} />
      ))}
      {roleRequests.data?.requests.map((r) => (
        <Row key={r.id} icon={<RolesIcon color={t.accent} size={20} />} title={requestWords(r)}
          subtitle={r.canDecide ? `${r.requestedBy.displayName} asks for approval as ${r.roleName}` : `Waiting for approval · ${r.roleName}`} onPress={() => router.push(`${base}/role/${r.roleId}` as never)} />
      ))}
      {adminChanges.data?.map((c) => (
        <Row key={c.id} icon={<PencilIcon color={t.accent} size={20} />} title={changeTitle(c.statement)} subtitle={c.you.canAccept ? 'Do you accept?' : 'Do you agree?'} onPress={() => router.push(`${base}/admin-change/${c.id}` as never)} />
      ))}
      {IS_WEB && toSign.data?.requests.length ? <Body muted>Sign these in the CoActOS app on your phone.</Body> : null}
      {toSign.data?.requests.map((r) => (
        <Row key={r.ceremonyId} icon={<PencilIcon color={t.accent} size={20} />} title={requestLabel(r)} onPress={() => router.push(`${base}/sign/${r.ceremonyId}` as never)} />
      ))}
      {agreementsToSign.data?.agreements.map((a) => (
        <Row key={a.id} icon={<AgreementsIcon color={t.accent} size={20} />} title={`Sign “${a.title}”`} subtitle={a.circleName ?? 'Agreement'} onPress={() => router.push(`${base}/agreement/${a.id}` as never)} />
      ))}
      {me?.can['org.invite'] && applications.data?.requests.length ? (
        <Row icon={<ProfileIcon color={t.accent} size={20} />} title={`${applications.data.requests.length} ${applications.data.requests.length === 1 ? 'person asks' : 'people ask'} to join`}
          subtitle={applications.data.requests.map((r) => r.requesterName).slice(0, 3).join(', ')} onPress={() => router.push(`${base}/join-requests` as never)} />
      ) : null}

      {upcoming.data?.occurrences.some((o) => !o.cancelled) ? <SectionTitle>Coming up</SectionTitle> : null}
      {upcoming.data?.occurrences.filter((o) => !o.cancelled).slice(0, 4).map((o) => (
        <Row key={`${o.meetingId}${o.occurrenceStart}`} icon={<MeetingsIcon color={t.accent} size={20} />} title={o.title}
          subtitle={`${new Date(o.startsAt).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}${o.circleName ? ` · ${o.circleName}` : ''}`}
          onPress={() => router.push(`${base}/meeting/${o.meetingId}` as never)} />
      ))}

      {myRoles.data?.roles.length ? <SectionTitle>Your roles</SectionTitle> : null}
      {myRoles.data?.roles.map((r) => (
        <Row key={r.assignmentId} icon={<RolesIcon color={t.accent} size={20} />} title={r.name}
          subtitle={`${r.circleName ?? me?.org.name ?? ''}${r.status === 'offered' ? ' · offered to you, open to answer' : ''}`}
          onPress={() => router.push(`${base}/role/${r.roleId}` as never)} />
      ))}

      {me?.can['org.invite'] ? (
        <>
          <SectionTitle>Invite people</SectionTitle>
          <ErrorText error={actionError} />
          {invite ? (
            <Card>
              <View style={{ alignSelf: 'center', padding: 6, borderRadius: 14, backgroundColor: '#ffffff' }}><SvgXml xml={invite.svg} width={220} height={220} /></View>
              <Body style={{ textAlign: 'center', marginTop: 8 }}>People scan this with the CoActOS app on their phone.</Body>
              <Body muted style={{ textAlign: 'center' }}>Up to {invite.maxUses} people, until {new Date(invite.expiresAt).toLocaleDateString()}.</Body>
              <Button label={copied ? 'Copied' : 'Copy the link'} kind="secondary" onPress={() => { void Clipboard.setStringAsync(invite.joinUrl); setCopied(true); }} />
            </Card>
          ) : (
            <Button label="Make an invitation" kind="secondary" onPress={createInvite} busy={busy} />
          )}
        </>
      ) : null}

      <SectionTitle>More</SectionTitle>
      <Row icon={<ConnectionsIcon color={t.accent} size={20} />} title="Connect to a member" subtitle="Meet in person and keep proof that you did" onPress={() => router.push(`${base}/connect-member` as never)} />
      <Row icon={<LinkIcon color={t.accent} size={20} />} title={IS_WEB ? 'This browser' : 'Signed-in computers'} onPress={() => router.push(`${base}/devices` as never)} />
      {credentials ? (
        <Body muted>
          {credentials.held} membership{credentials.held === 1 ? '' : 's'} from this organization kept with your identity on this phone
          {credentials.revoked ? ` (${credentials.revoked} revoked)` : ''}.
        </Body>
      ) : null}
      {IS_WEB && me?.signedInWith === 'linked-browser' ? (
        <Button label="Sign out this computer" kind="link"
          onPress={() => {
            void (async () => {
              try { const c = await browserClient(); await c.unlink(); } catch { /* already gone */ }
              router.replace('/link' as never);
            })();
          }} />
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
  if (r.artifactType === 'agent-sponsorship') return `Answer for the AI agent ${r.artifact.agent?.name}`;
  return `Sign: ${r.artifactType}`;
}
