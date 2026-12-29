/** What there is to know about the organization itself, for every member: its identity, its address and the communities inside it. */
import { Image, Linking, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useOrg } from '../../../org-context';
import { orgParam } from '../../../session';
import { useLoad } from '../../../use-load';
import { whenIt } from '../../../backup-words';
import { AssetsIcon, DocumentIcon, GroupsIcon, FlagIcon, LockIcon, MembersIcon, ServerIcon } from '../../../icons';
import { useServerUpdate, useStanding } from '../../../version-notice';
import { Body, Card, CardTitle, ErrorText, Identifier, Note, PageTitle, Row, Screen, SectionTitle, shortDid, useTheme } from '../../../ui';

export default function OrgInfo() {
  const t = useTheme();
  const router = useRouter();
  const { session, me, error } = useOrg();
  // The page anyone can open says the rest: its description, picture and how many members it has.
  const page = useLoad((s, tok) => s.api.orgLanding(tok), []);
  const inside = useLoad(async (s, tok) => (await s.api.circles(tok)).circles.filter((c) => c.vtcDid && !c.archived), []);
  const { server } = useStanding(session?.instance ?? null);
  const update = useServerUpdate(session?.instance ?? null, me?.isOrgAdmin ?? false);
  // Nothing on a server from before 1.0.17.
  const backups = useLoad(async (s, tok) => (me?.isOrgAdmin ? s.api.backups(tok).catch(() => null) : null), [me?.isOrgAdmin]).data ?? null;
  const base = session ? `/org/${orgParam(session.instance)}` : '';
  const logo = page.data?.logoUrl ?? null;
  return (
    <Screen title="Organization info" onBack={() => router.back()}>
      <ErrorText error={error ?? page.error} />
      {me ? (
        <>
          <Card>
            {logo ? <View style={{ alignSelf: 'flex-start', backgroundColor: '#ffffff', borderRadius: 14, padding: 8, marginBottom: 14 }}><Image source={{ uri: logo.startsWith('/') ? `${session?.instance}${logo}` : logo }} accessibilityLabel={`Logo of ${me.org.name}`} style={{ width: 160, height: 96, resizeMode: 'contain' }} /></View> : null}
            <PageTitle>{me.org.name}</PageTitle>
            {page.data?.description ? <Body>{page.data.description}</Body> : null}
            {page.data ? <Note>{`${page.data.memberCount} ${page.data.memberCount === 1 ? 'member' : 'members'}`}</Note> : null}
            <Note>{`${me.org.domain}${server ? ` · Server version ${server}` : ''}`}</Note>
          </Card>

          <SectionTitle>Identity</SectionTitle>
          <Card>
            <CardTitle>Verifiable Trust Network (VTN)</CardTitle>
            <Note>{me.org.name} has an identity of its own. Memberships, roles and decisions are signed with it, so anyone can check that they really come from here.</Note>
            <Identifier value={me.org.vtnDid} />
          </Card>

          {inside.data?.length ? (
            <>
              <SectionTitle>Communities inside it</SectionTitle>
              <Body muted>Each of these is a Verifiable Trust Community (VTC) with its own identity. Open one to see all of it.</Body>
              {inside.data.map((c) => (
                <Row key={c.id} icon={<GroupsIcon color={t.accent} size={20} />} title={c.name}
                  subtitle={`${c.parentId === null ? 'Space' : c.kind === 'team' ? 'Team' : 'Project'} · ${shortDid(c.vtcDid!)}`}
                  onPress={() => router.push(`${base}/group/${c.id}` as never)} />
              ))}
            </>
          ) : null}

          <SectionTitle>More</SectionTitle>
          <Row icon={<MembersIcon color={t.accent} size={20} />} title="Members" onPress={() => router.push(`${base}/members` as never)} />
          {me.adminRule ? <Row icon={<LockIcon color={t.accent} size={20} />} title="Admins" subtitle="Who they are and how that is decided" onPress={() => router.push(`${base}/admins` as never)} /> : null}
          {me.safety ? <Row icon={<FlagIcon color={t.accent} size={20} />} title={me.isOrgAdmin ? 'Reports and blocking' : 'Reporting and blocking'} subtitle={me.safety.reports ? `${me.safety.reports} waiting` : 'If someone or something is not OK'} onPress={() => router.push(`${base}/safety` as never)} /> : null}
          {me.isOrgAdmin ? <Row icon={<ServerIcon color={t.accent} size={20} />} title="Server update" subtitle={update?.newest ? `Version ${update.newest} is out` : 'Which version it runs, and what is new'} onPress={() => router.push(`${base}/update` as never)} /> : null}
          {me.isOrgAdmin && backups ? <Row icon={<AssetsIcon color={t.accent} size={20} />} title="Backups" subtitle={backups.state === 'late' ? 'They have stopped' : backups.last ? `Last one: ${whenIt(backups.last.at)}` : 'A copy of everything, every night'} onPress={() => router.push(`${base}/backups` as never)} /> : null}
          {session ? <Row icon={<DocumentIcon color={t.accent} size={20} />} title="Public page" subtitle="What anyone sees at its address" onPress={() => void Linking.openURL(`${session.instance}/`)} /> : null}
        </>
      ) : null}
    </Screen>
  );
}
