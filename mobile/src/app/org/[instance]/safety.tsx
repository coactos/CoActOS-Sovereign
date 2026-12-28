/** Whom you blocked and, for admins, what was reported. */
import { useState } from 'react';
import { View } from 'react-native';
import { useRouter } from 'expo-router';
import { REPORT_REASONS, type Report, type ReportOutcome } from '@coactos/client-core';
import { useOrg } from '../../../org-context';
import { orgParam } from '../../../session';
import { useLoad } from '../../../use-load';
import { Actions, agoWithin, Badge, Body, Button, Card, CardTitle, ErrorText, Field, Note, Row, Screen, SectionTitle } from '../../../ui';

const OUTCOME: Record<ReportOutcome, string> = { removed: 'Message removed', handled: 'Dealt with', nothing: 'Nothing changed' };

export default function SafetyPage() {
  const router = useRouter();
  const { me, session } = useOrg();
  const { data, error, act } = useLoad((s, tok) => s.api.safety(tok), []);
  const base = session ? `/org/${orgParam(session.instance)}` : '';
  const open = data?.reports?.filter((r) => !r.closed) ?? [];
  const closed = data?.reports?.filter((r) => r.closed) ?? [];
  const close = (r: Report, outcome: ReportOutcome, answer: string) => act((s, tok) => s.api.closeReport(tok, r.id, { outcome, answer }));
  return (
    <Screen title={me?.isOrgAdmin ? 'Reports and blocking' : 'Reporting and blocking'} onBack={() => router.back()}>
      <ErrorText error={error} />
      {data?.reports ? (
        <>
          <SectionTitle>Waiting for an admin</SectionTitle>
          {open.length ? open.map((r) => <ReportCard key={r.id} r={r} base={base} onClose={(o, a) => close(r, o, a)} />) : <Body muted>No reports are waiting.</Body>}
          {closed.length ? <><SectionTitle>Looked at</SectionTitle>{closed.map((r) => <ReportCard key={r.id} r={r} base={base} />)}</> : null}
          <Body muted>If a report is about you, you don’t see it here. The other admins do.</Body>
        </>
      ) : null}
      {data ? (
        <>
          <SectionTitle>To report something</SectionTitle>
          <Body muted>Tap a message in a chat, or open a document or someone’s card, and choose Report. It goes to the admins here.</Body>
          <SectionTitle>People you blocked</SectionTitle>
          {data.blocked.length ? null : <Body muted>Nobody. You can block someone on their card.</Body>}
          {data.blocked.map((b) => (
            <Row key={b.did} title={b.displayName} trailing={<Button label="Unblock" kind="link" onPress={() => void act((s, tok) => s.api.setBlocked(tok, b.did, false))} />} />
          ))}
        </>
      ) : null}
    </Screen>
  );
}

function ReportCard({ r, base, onClose }: { r: Report; base: string; onClose?: (outcome: ReportOutcome, answer: string) => Promise<unknown> }) {
  const router = useRouter();
  const [answer, setAnswer] = useState('');
  const [busy, setBusy] = useState(false);
  const go = async (o: ReportOutcome) => { setBusy(true); await onClose?.(o, answer); setBusy(false); };
  const { document: doc } = r;
  return (
    <Card>
      <CardTitle>{REPORT_REASONS[r.reason] ?? r.reason}</CardTitle>
      <Note>{`${r.reporter.displayName} reported ${r.subject === 'person' ? r.about.displayName : `a ${r.subject} by ${r.about.displayName}`}, ${agoWithin(r.createdAt)}`}</Note>
      {r.quote ? <><Body style={{ marginTop: 10, marginBottom: 2 }}>{`“${r.quote}”`}</Body><Note>{`As ${r.reporter.displayName}’s app showed it. The server can’t read messages, so it can’t confirm the words.`}</Note></> : null}
      {doc ? <Button label={`Open “${doc.title}”`} kind="link" onPress={() => router.push(`${base}/document/${doc.id}${doc.circleId ? `?circleId=${encodeURIComponent(doc.circleId)}` : ''}` as never)} /> : null}
      {r.note ? <Body style={{ marginTop: 10 }}>{r.note}</Body> : null}
      {r.closed ? (
        <>
          <View style={{ flexDirection: 'row', marginTop: 10 }}><Badge label={OUTCOME[r.closed.outcome]} tone={r.closed.outcome === 'nothing' ? 'muted' : 'ok'} /></View>
          <Note>{`${r.closed.by}, ${agoWithin(r.closed.at)}${r.closed.answer ? `: ${r.closed.answer}` : ''}`}</Note>
        </>
      ) : (
        <>
          {r.about.here ? <Button label={`Open ${r.about.displayName}’s card`} kind="link" onPress={() => router.push(`${base}/member/${encodeURIComponent(r.about.did)}` as never)} /> : null}
          <Field label={`Answer to ${r.reporter.displayName} (optional)`} value={answer} onChangeText={setAnswer} multiline maxLength={1000} />
          <Actions>
            {r.subject === 'message' ? <Button label="Remove the message" kind="danger" busy={busy} onPress={() => void go('removed')} /> : null}
            <Button label="Dealt with" busy={busy} onPress={() => void go('handled')} />
            <Button label="Nothing to do" kind="secondary" busy={busy} onPress={() => void go('nothing')} />
          </Actions>
        </>
      )}
    </Card>
  );
}
