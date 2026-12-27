/** One AI agent: who answers for it, its roles, and pausing, resuming or ending it. */
import { useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { AGENT_STATE, dollars, endsSoon, longDate, scheduleWords, useWords, webWords } from '../../../../agent-words';
import { AgentActivity } from '../../../../agent-activity';
import { AgentOffers, AgentTools } from '../../../../agent-tools';
import { RolesIcon } from '../../../../icons';
import { useOrg } from '../../../../org-context';
import { IS_WEB, orgParam } from '../../../../session';
import { useLoad } from '../../../../use-load';
import { Actions, Badge, Body, Button, Card, ErrorText, Field, Row, Screen, SectionTitle, useTheme } from '../../../../ui';

export default function Agent() {
  const t = useTheme();
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id: string }>();
  const { me } = useOrg();
  const { data, error, act, reload, session } = useLoad((s, tok) => s.api.agent(tok, id), [id]);
  const [asking, setAsking] = useState<'pause' | 'end' | 'step-back' | null>(null);
  const [tasking, setTasking] = useState(false);
  const [reason, setReason] = useState('');
  // It takes on its role by itself, within a minute or so.
  const starting = Boolean(data?.agent.hire && !data.agent.hire.ceremonyId && !data.agent.hire.error);
  useEffect(() => {
    if (!starting) return;
    const timer = setInterval(() => void reload(), 10_000);
    return () => clearInterval(timer);
  }, [starting, reload]);
  const base = session ? `/org/${orgParam(session.instance)}` : '';
  if (!data) return <Screen title="AI agent" onBack={() => router.back()}><ErrorText error={error} /></Screen>;
  const a = data.agent;
  const live = a.state !== 'waiting' && a.state !== 'ended';
  const mine = a.sponsor?.did === me?.did;
  const change = (what: 'pause' | 'resume' | 'end' | 'step-back', why = '') =>
    void act((s, tok) => s.api.changeAgent(tok, id, what, why)).then((ok) => { if (ok) { setAsking(null); setReason(''); } });
  const sponsor = () => void act(async (s, tok) => {
    const { ceremonyId } = await s.api.sponsorAgent(tok, id);
    if (!IS_WEB) router.push(`${base}/sign/${ceremonyId}` as never);
  });
  const task = (r: { id: string; circleId: string | null }) => router.push(`${base}/task/new?circleId=${r.circleId ?? 'org'}&roleId=${encodeURIComponent(r.id)}` as never);
  const line = (label: string, value: string) => (
    <View style={{ marginTop: 8 }}>
      <Text style={{ color: t.muted, fontSize: 14 }}>{label}</Text>
      <Text style={{ color: t.fg, fontSize: 16 }}>{value}</Text>
    </View>
  );

  return (
    <Screen title={a.name} onBack={() => router.back()}>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', marginBottom: 12 }}>
        <Badge label="AI agent" tone="accent" />
        {a.outside ? <Badge label={mine || a.toSign ? 'Your own' : 'A member’s own'} /> : null}
        <Badge {...AGENT_STATE[a.state]} />
      </View>
      {a.about ? <Body>{a.about}</Body> : null}
      <ErrorText error={error} />

      {a.paused ? (
        <Card>
          <Body style={{ marginBottom: 0 }}>{a.paused.by} paused it on {longDate(a.paused.at)}{a.paused.reason ? `: “${a.paused.reason}”` : '.'}</Body>
          {!a.can.resume ? <Body muted style={{ marginTop: 6, marginBottom: 0 }}>{a.paused.as === 'admin' ? 'An organization admin can resume it.' : 'Its sponsor can resume it.'}</Body> : null}
        </Card>
      ) : null}
      {a.state === 'unsponsored' ? <Card><Body style={{ marginBottom: 0 }}>Nobody answers for this agent now, so it can do nothing. It continues when {mine ? 'you sign' : 'a member signs'} as its sponsor.</Body></Card> : null}
      {a.toSign ? (
        <Card>
          <Text style={{ color: t.fg, fontSize: 16, fontWeight: '600' }}>Waiting for your signature</Text>
          <Body muted style={{ marginTop: 4 }}>{IS_WEB ? 'Open the CoActOS app on your phone to answer for this agent.' : 'You answer for this agent by signing with your identity.'}</Body>
          {IS_WEB ? null : <Button label="Review and sign" onPress={() => router.push(`${base}/sign/${a.toSign}` as never)} />}
        </Card>
      ) : null}
      {live && mine && a.hire ? (
        <Card>
          <Text style={{ color: t.fg, fontSize: 16, fontWeight: '600' }}>{a.hire.error ? `The role ${a.hire.role} could not be offered` : starting ? `Taking on the role ${a.hire.role}` : `One more signature: the role ${a.hire.role}`}</Text>
          <Body muted style={{ marginTop: 4 }}>{a.hire.error || (starting ? 'You have signed. It takes on the role by itself within a minute or two, and then starts on its tasks.' : IS_WEB ? 'Open the CoActOS app on your phone to give it the role. Then it can start.' : 'Sign to give it the role. Then it can start.')}</Body>
          {a.hire.error ? <Button label="Try again" onPress={() => void act((s, tok) => s.api.retryAgentHire(tok, id))} />
            : a.hire.ceremonyId && !IS_WEB ? <Button label="Review and sign" onPress={() => router.push(`${base}/sign/${a.hire!.ceremonyId}` as never)} /> : null}
        </Card>
      ) : null}
      {live && mine && a.keys && session ? <AgentOffers agent={a} session={session} onAnswered={reload} /> : null}

      <Card>
        {line('Who answers for it', a.sponsor ? `${a.sponsor.displayName}${mine ? ' (you)' : ''}` : 'Nobody')}
        {a.outside === undefined || a.state === 'ended' ? null : line('Where it runs', a.outside ? `Outside the organization, with ${mine || a.toSign ? 'you' : a.sponsor?.displayName ?? 'its owner'}. It usually works only when started there, and may work for others too.` : 'On the organization’s agent service. It starts by itself.')}
        {a.sponsor && a.validUntil ? line(a.state === 'unsponsored' ? 'Ended' : 'Until', longDate(a.validUntil)) : null}
        {a.endedAt ? line('Ended', longDate(a.endedAt)) : null}
        {line('Its code', a.code)}
        {a.use && live ? line('AI use', useWords(a.use).line) : null}
        {a.use && live && useWords(a.use).note ? <Body muted style={{ marginTop: 6, marginBottom: 0 }}>{useWords(a.use).note}</Body> : null}
      </Card>

      {a.hosting && live ? (
        <>
          <SectionTitle>How it works</SectionTitle>
          <Card>
            {line('When', scheduleWords(a.hosting.settings.schedule))}
            {line('Web', webWords(a.hosting.settings.web))}
            {line('Limits', `${dollars(a.hosting.settings.runCents)} a run, ${dollars(a.hosting.settings.monthCents)} a month`)}
            {a.hosting.settings.instructions ? line('Instructions', a.hosting.settings.instructions) : null}
            {a.hosting.pending ? <Body muted style={{ marginTop: 8, marginBottom: 0 }}>Your last change takes effect within a minute or so.</Body> : null}
            <ErrorText error={a.hosting.error || null} />
            <Button label="Change" kind="secondary" onPress={() => router.push(`${base}/agent-setup?id=${encodeURIComponent(a.id)}` as never)} />
          </Card>
        </>
      ) : null}

      {live ? <AgentTools agent={a} act={act} reload={reload} /> : null}

      {live ? <SectionTitle>Its roles</SectionTitle> : null}
      {live && !a.roles.length && !a.hire ? <Body muted>It holds no role. Offer it one from the role’s page.</Body> : null}
      {a.roles.map((r) => <Row key={r.id} icon={<RolesIcon color={t.accent} size={20} />} title={r.name} subtitle={r.circleName ?? 'Organization-wide'} onPress={() => router.push(`${base}/role/${r.id}` as never)} />)}
      {a.state === 'active' && a.roles.length ? (
        <>
          <Button label="Give it a task" onPress={() => (a.roles.length === 1 ? task(a.roles[0]) : setTasking(!tasking))} />
          {tasking ? a.roles.map((r) => <Row key={r.id} title={`In the role ${r.name}`} subtitle={r.circleName ?? 'Organization-wide'} onPress={() => task(r)} />) : null}
        </>
      ) : null}
      {a.state !== 'waiting' && (mine || me?.isOrgAdmin) ? <AgentActivity id={a.id} /> : null}

      {asking ? (
        <Card>
          <Text style={{ color: t.fg, fontSize: 16, fontWeight: '600' }}>{asking === 'pause' ? `Pause ${a.name}?` : asking === 'end' ? `End ${a.name}?` : `Stop answering for ${a.name}?`}</Text>
          <Body muted style={{ marginTop: 4 }}>
            {asking === 'pause' ? 'It can do nothing until it is resumed. It keeps its roles.'
              : asking === 'end' ? 'It stops being a member, and its roles end. What it did stays on record. It would have to join again to come back.'
                : 'It can do nothing until another member answers for it.'}
          </Body>
          {asking === 'pause' ? <Field label="Why (optional)" value={reason} onChangeText={setReason} maxLength={500} /> : null}
          <Actions>
            <Button label={asking === 'pause' ? 'Pause now' : asking === 'end' ? 'End this agent' : 'Stop answering for it'} kind={asking === 'pause' ? 'primary' : 'danger'} onPress={() => change(asking, reason)} />
            <Button label="Cancel" kind="secondary" onPress={() => setAsking(null)} />
          </Actions>
        </Card>
      ) : (
        <Actions>
          {a.can.pause ? <Button label="Pause" onPress={() => setAsking('pause')} /> : null}
          {a.can.resume ? <Button label="Resume" onPress={() => change('resume')} /> : null}
          {a.can.sponsor && !a.toSign && (!mine || endsSoon(a.validUntil)) ? <Button label={mine ? 'Answer for it for longer' : 'Answer for this agent'} kind="secondary" onPress={sponsor} /> : null}
          {a.can.stepBack ? <Button label="Stop answering for it" kind="link" onPress={() => setAsking('step-back')} /> : null}
          {a.can.end ? <Button label={a.state === 'waiting' ? 'Turn it away' : 'End this agent'} kind="link" onPress={() => (a.state === 'waiting' ? change('end') : setAsking('end'))} /> : null}
        </Actions>
      )}
    </Screen>
  );
}
