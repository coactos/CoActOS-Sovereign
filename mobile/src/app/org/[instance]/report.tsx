/** Report a message, a document or a person to the organization's admins. */
import { useState } from 'react';
import { useRouter } from 'expo-router';
import { REPORT_REASONS, type ReportReason } from '@coactos/client-core';
import { useOrg } from '../../../org-context';
import { reportDraft } from '../../../report';
import { Body, Button, Card, CardTitle, Checkbox, ErrorText, Field, Note, Screen } from '../../../ui';

export default function ReportForm() {
  const router = useRouter();
  const { session, me } = useOrg();
  const [draft] = useState(reportDraft);
  const [reason, setReason] = useState<ReportReason | null>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [seenBy, setSeenBy] = useState<number | null>(null);

  const send = async () => {
    if (!session || !draft || !reason) return;
    setBusy(true); setError(null);
    const { what: _what, ...about } = draft;
    try { setSeenBy((await session.api.report(await session.token(), { ...about, reason, note })).seenBy); }
    catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };

  if (seenBy !== null) {
    return (
      <Screen title="Thank you" onBack={() => router.back()}>
        {seenBy
          ? <Body>{`${seenBy === 1 ? 'An admin' : 'The admins'} of ${me?.org.name ?? 'the organization'} can see your report now. You get a notification when someone has looked at it.`}</Body>
          : <Body>{`Your report is saved, but the only admin of ${me?.org.name ?? 'this organization'} is the one it is about, and they can’t see it. If you are in danger, call the police. Under Profile, “Terms of use” says how to reach CoActOS.`}</Body>}
        <Button label="Done" onPress={() => router.back()} />
      </Screen>
    );
  }
  return (
    <Screen title="Report" onBack={() => router.back()}>
      {draft ? (
        <>
          <Card>
            <CardTitle>{draft.what}</CardTitle>
            {draft.quote ? <Body style={{ marginBottom: 4 }}>{`“${draft.quote}”`}</Body> : null}
            <Note>{`${draft.subject === 'message' ? 'The admins will be able to read this message. ' : ''}They see that the report is from you. The person it is about is not told.`}</Note>
          </Card>
          {(Object.entries(REPORT_REASONS) as Array<[ReportReason, string]>).map(([key, label]) => (
            <Checkbox key={key} label={label} checked={reason === key} onChange={(on) => setReason(on ? key : null)} />
          ))}
          <Field label="What happened (optional)" value={note} onChangeText={setNote} multiline maxLength={2000} />
          <ErrorText error={error} />
          <Button label="Send the report" busy={busy} disabled={!reason} onPress={() => void send()} />
        </>
      ) : <Body>There is nothing to report here. Go back and choose it again.</Body>}
    </Screen>
  );
}
