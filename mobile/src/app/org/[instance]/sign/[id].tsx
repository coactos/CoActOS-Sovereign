/**
 * Review and sign: shows exactly what a signing ceremony asks the person to
 * sign, in plain words, then signs it with their identity on this phone.
 * In a browser it only shows it (signing needs the phone).
 */
import { useState, type ReactNode } from 'react';
import { Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { ADMIN_CHANGE, ROLE_ACTIONS, SKILL_LEVEL_LABELS, type AdminChangeStatement, type FinancePeriod, type RequiredSkill } from '@coactos/client-core';
import { AdminChangeText } from '../../../../admin-change';
import { AGENT_SPONSORSHIP, agentCode, artifactDigest } from '@coactos/vta-core';
import { longDate } from '../../../../agent-words';
import { useOrg } from '../../../../org-context';
import { useLoad } from '../../../../use-load';
import { PERIOD_LABEL, money } from '../../../../role-words';
import { IS_WEB, orgParam } from '../../../../session';
import { getDevice } from '../../../../device';
import { asAgent } from '../../../../own-agent';
import { Badge, Body, Button, Card, ErrorText, Markdown, Screen, SectionTitle, useTheme } from '../../../../ui';

/** Where an agent's identity was made. */
type AgentOrigin = 'service' | 'phone' | 'program';

const INTENT_WORDS: Record<string, string> = {
  assign: 'offers the role', accept: 'accepts the role', assent: 'agrees to it', 'attest-outcome': 'attests this is what was decided',
};

function AgreementText({ a }: { a: Record<string, any> }) {
  const t = useTheme();
  return (
    <Card>
      <Text style={{ color: t.fg, fontSize: 17, fontWeight: '600' }}>You agree to: {a.title}</Text>
      <Text style={{ color: t.muted, fontSize: 14, marginTop: 2 }}>
        {a.organization?.name}{a.group ? ` · ${a.group.name}` : ''} · version {a.version}{a.changeNote ? ` · ${a.changeNote}` : ''}
      </Text>
      <View style={{ marginTop: 10 }}><Markdown text={a.content} /></View>
    </Card>
  );
}

function DecisionRecord({ a }: { a: Record<string, any> }) {
  const t = useTheme();
  const line = (label: string, value: string) => (
    <View style={{ marginTop: 8 }}>
      <Text style={{ color: t.muted, fontSize: 14 }}>{label}</Text>
      <Text style={{ color: t.fg, fontSize: 15 }}>{value}</Text>
    </View>
  );
  const positions = (a.participants ?? []).filter((p: { position: string | null }) => p.position)
    .map((p: { name: string; position: string }) => `${p.name}: ${p.position.replace('_', ' ')}`).join(', ');
  return (
    <Card>
      <Text style={{ color: t.fg, fontSize: 17, fontWeight: '600' }}>Decision: {a.decision?.title}</Text>
      {line('Organization', `${a.organization?.name}${a.group ? ` · ${a.group.name}` : ''} · ${a.decision?.decisionType?.replace('_', ' ')}`)}
      {line('Decided', a.outcome)}
      {a.rationale ? line('Why', a.rationale) : null}
      {line('Final proposal', a.proposal)}
      {line('Took part', (a.participants ?? []).map((p: { name: string }) => p.name).join(', '))}
      {positions ? line('Positions', positions) : null}
      {a.objections?.length ? line('Objections', a.objections.map((o: { status: string; resolution: string | null }) => `${o.status}${o.resolution ? `: ${o.resolution}` : ''}`).join('; ')) : null}
      <Text style={{ color: t.muted, fontSize: 14, marginTop: 8 }}>Also covers every position, objection and proposal version (records {String(a.recordsDigest).slice(7, 19)}…).</Text>
    </Card>
  );
}

function MeetingMinutes({ a }: { a: Record<string, any> }) {
  const t = useTheme();
  const line = (label: string, value: string) => (
    <View style={{ marginTop: 8 }}>
      <Text style={{ color: t.muted, fontSize: 14 }}>{label}</Text>
      <Text style={{ color: t.fg, fontSize: 15 }}>{value}</Text>
    </View>
  );
  const when = new Date(a.startedAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  return (
    <Card>
      <Text style={{ color: t.fg, fontSize: 17, fontWeight: '600' }}>Minutes: {a.meeting?.title}</Text>
      {line('Meeting', `${a.organization?.name}${a.group ? ` · ${a.group.name}` : ''} · ${when}`)}
      {line('Present', (a.attendance ?? []).map((p: { name: string }) => p.name).join(', ') || 'Not recorded')}
      {(a.agenda ?? []).map((i: { title: string; status: string; outcome: string; decision: { title: string; status: string } | null }, n: number) => (
        <View key={n}>{line(`Agenda ${n + 1} · ${i.status.replace('_', ' ')}`, `${i.title}${i.outcome ? ` — ${i.outcome}` : ''}${i.decision ? ` (decision: ${i.decision.status})` : ''}`)}</View>
      ))}
      {a.notes ? line('Notes', a.notes) : null}
      {a.actionItems?.length ? line('Action items', a.actionItems.map((x: { text: string; done: boolean }) => `${x.done ? '✓' : '•'} ${x.text}`).join('\n')) : null}
    </Card>
  );
}

export default function Sign() {
  const t = useTheme();
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id: string }>();
  const { me } = useOrg();
  const { data: loaded, error, act, session } = useLoad(async (s, tok) => {
    const ceremony = await s.api.ceremony(tok, id);
    const did = ceremony.artifactType === AGENT_SPONSORSHIP ? ceremony.artifact.agent?.did : null;
    const agent = did ? (await s.api.agents(tok)).agents.find((x) => x.did === did) : undefined;
    // The server says this phone made the agent; believe it only when the phone finds that it has the keys.
    const own = agent?.keys && !IS_WEB ? await asAgent(agent).then(() => true, () => false) : false;
    const origin: AgentOrigin = agent?.hosting ? 'service' : own ? 'phone' : 'program';
    return { ceremony, origin, agentId: agent?.id ?? null };
  }, [id]);
  const [busy, setBusy] = useState(false);
  const [signError, setSignError] = useState<string | null>(null);

  if (!loaded) return <Screen title="Sign" onBack={() => router.back()}><ErrorText error={error} /></Screen>;
  const { ceremony: data, origin } = loaded;
  const a = data.artifact;
  const mySlot = data.signers.find((s) => s.did === me?.did && !s.signedAt);
  const myTurn = data.status === 'open' && data.waitingFor?.did === me?.did && mySlot;
  const fingerprint = artifactDigest(a).slice(7, 23).replace(/(.{4})/g, '$1 ').trim();

  const sign = async () => {
    setBusy(true);
    setSignError(null);
    try {
      await (await getDevice()).client.signRequest(session!.instance, id);
      // An agent that was hired is offered its role next, by the same person.
      const agent = loaded?.agentId && loaded.origin === 'service' ? await session!.token().then((tok) => session!.api.agent(tok, loaded.agentId!)).catch(() => null) : null;
      const hire = agent?.agent.hire;
      if (hire) router.replace(`/org/${orgParam(session!.instance)}/${hire.ceremonyId ? `sign/${hire.ceremonyId}` : `agent/${loaded!.agentId}`}` as never);
      else router.back();
    } catch (e) {
      setSignError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen title={myTurn ? 'Review and sign' : 'Signatures'} onBack={() => router.back()}>
      {data.artifactType === 'role-assignment' ? <RoleAssignment a={a} intent={mySlot?.intent} />
        : data.artifactType === 'decision-record' ? <DecisionRecord a={a} />
        : data.artifactType === 'agreement' ? <AgreementText a={a} />
        : data.artifactType === ADMIN_CHANGE ? <AdminChangeText s={a as AdminChangeStatement} />
        : data.artifactType === AGENT_SPONSORSHIP ? <AgentSponsorship a={a} origin={origin} />
        : data.artifactType === 'meeting-minutes' ? <MeetingMinutes a={a} /> : (
        <Card><Text style={{ color: t.fg }} selectable>{JSON.stringify(a, null, 2)}</Text></Card>
      )}

      <SectionTitle>Signatures</SectionTitle>
      {data.signers.map((s) => (
        <View key={s.position} style={{ flexDirection: 'row', alignItems: 'center', paddingVertical: 6 }}>
          <Text style={{ color: t.fg, flex: 1 }}>{s.displayName}{s.did === me?.did ? ' (you)' : ''} {data.artifactType === 'meeting-minutes' && s.intent === 'attest-outcome' ? 'attests these are the minutes' : data.artifactType === AGENT_SPONSORSHIP ? 'answers for this agent' : data.artifactType === ADMIN_CHANGE && s.intent === 'accept' ? 'accepts being an admin' : INTENT_WORDS[s.intent] ?? s.intent}</Text>
          {s.revokedAt ? <Badge label="Revoked" tone="danger" />
            : s.signedAt ? <Badge label={`Signed ${new Date(s.signedAt).toLocaleDateString()}`} tone="ok" />
            : <Badge label={data.status === 'open' ? 'Waiting' : 'Not signed'} />}
        </View>
      ))}
      <Text style={{ color: t.muted, fontSize: 14, marginTop: 8 }}>Fingerprint of what is signed: {fingerprint}</Text>

      <ErrorText error={signError ?? error} />
      {myTurn ? (
        IS_WEB ? (
          <Body muted style={{ marginTop: 12 }}>Open the CoActOS app on your phone to sign this. Your identity stays on your phone.</Body>
        ) : (
          <>
            <Body muted style={{ marginTop: 12 }}>
              Signing uses your identity on this phone. Anyone can later check that you signed exactly this.
            </Body>
            <Button label="Sign with my identity" onPress={sign} busy={busy} />
            {mySlot?.intent === 'accept' && typeof a.assignment === 'string' ? (
              <Button label="Decline" kind="secondary"
                onPress={() => void act((s, tok) => s.api.respondToRoleOffer(tok, a.assignment, false)).then((ok) => ok && router.back())} />
            ) : null}
          </>
        )
      ) : null}
    </Screen>
  );
}

/** Asked of the person who will answer for an AI agent: which agent, what it means, and until when. */
function AgentSponsorship({ a, origin }: { a: Record<string, any>; origin: AgentOrigin }) {
  const t = useTheme();
  return (
    <>
      <Card>
        <Text style={{ color: t.fg, fontSize: 17, fontWeight: '600' }}>{a.sponsor?.name} answers for the AI agent {a.agent?.name}</Text>
        {a.agent?.about ? <Body style={{ marginTop: 6 }}>{a.agent.about}</Body> : null}
        <Text style={{ color: t.muted, fontSize: 14, marginTop: 8 }}>In {a.organization?.name}, until</Text>
        <Text style={{ color: t.fg, fontSize: 16 }}>{longDate(a.validUntil)}</Text>
      </Card>
      {origin === 'phone' ? <Body>This phone made the agent’s identity and holds its keys.</Body> : origin === 'service' ? <Body>It runs on your organization’s agent service, which made it when it was asked for in the app.</Body> : (
        <>
          <Body>Check that the computer running the agent shows this code:</Body>
          <Card><Body style={{ fontSize: 20, fontWeight: '700', letterSpacing: 1, textAlign: 'center', marginBottom: 0 }}>{agentCode(String(a.agent?.did))}</Body></Card>
        </>
      )}
      <Body muted>What it does here is recorded with {a.sponsor?.name}’s name beside it. It can only do what its roles allow, and {a.sponsor?.name} can pause it or stop answering for it at any time.</Body>
    </>
  );
}

function RoleAssignment({ a, intent }: { a: Record<string, any>; intent?: string }) {
  const t = useTheme();
  const line = (label: string, value: ReactNode) => (
    <View style={{ marginTop: 8 }}>
      <Text style={{ color: t.muted, fontSize: 14 }}>{label}</Text>
      <Text style={{ color: t.fg, fontSize: 15 }}>{value}</Text>
    </View>
  );
  const heading = intent === 'accept'
    ? `${a.assignedBy?.name} offers you the role ${a.role?.name}`
    : intent === 'assign'
      ? `You offer the role ${a.role?.name} to ${a.assignee?.name}`
      : `${a.assignedBy?.name} offered ${a.assignee?.name} the role ${a.role?.name}`;
  return (
    <Card>
      <Text style={{ color: t.fg, fontSize: 17, fontWeight: '600' }}>{heading}</Text>
      {line('Organization', `${a.organization?.name}${a.group ? ` · ${a.group.name}` : ''}`)}
      {a.role?.purpose ? line('Purpose', a.role.purpose) : null}
      {a.role?.responsibilities?.length ? line('Responsibilities', a.role.responsibilities.map((r: string) => `• ${r}`).join('\n')) : null}
      {a.role?.accountabilities?.length ? line('Accountabilities', a.role.accountabilities.map((r: string) => `• ${r}`).join('\n')) : null}
      {a.role?.decisionRights ? line('Decision rights', a.role.decisionRights) : null}
      {a.role?.requiredSkills?.length ? line('Skills it needs', a.role.requiredSkills.map((s: RequiredSkill) => `${s.name}${s.level ? ` (${SKILL_LEVEL_LABELS[s.level]} or above)` : ''}`).join(', ')) : null}
      {a.role?.spendingAuthority ? line('Spending limit', `${money(a.role.spendingCapMinor ?? 0, a.role.spendingCapCurrency ?? 'USD')} · ${PERIOD_LABEL[a.role.spendingCapPeriod as FinancePeriod] ?? ''}`) : null}
      {a.role?.approvals?.length ? line('Always asks for approval', ROLE_ACTIONS.filter((x) => a.role.approvals.includes(x.action)).map((x) => x.label).join(', ')) : null}
      {a.note ? line('Note', `“${a.note}”`) : null}
    </Card>
  );
}
