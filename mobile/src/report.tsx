/** Reporting something to an organization's admins, and blocking someone there. */
import { useState } from 'react';
import { useRouter } from 'expo-router';
import type { NewReport } from '@coactos/client-core';
import { useOrg } from './org-context';
import { orgParam } from './session';
import { useLoad } from './use-load';
import { Button, ConfirmButton, ErrorText, Note } from './ui';

/** What is being reported. `what`: how the form names it. */
export type Draft = Omit<NewReport, 'reason' | 'note'> & { what: string };
/** Handed over in memory: someone's message has no place in an address. */
let draft: Draft | null = null;
export const reportDraft = () => draft;

/** Opens the form. Null on a server that has no reports yet. */
export function useReport(): ((d: Draft) => void) | null {
  const router = useRouter();
  const { me, session } = useOrg();
  if (!me?.safety || !session) return null;
  return (d) => { draft = d; router.push(`/org/${orgParam(session.instance)}/report` as never); };
}

/** On someone's card. AI agents can be reported, not blocked: an admin can end them. */
export function ReportOrBlock({ did, name, person }: { did: string; name: string; person: boolean }) {
  const report = useReport();
  const { data, error, act } = useLoad(async (s, tok) => (report ? s.api.safety(tok) : null), [Boolean(report)]);
  const [busy, setBusy] = useState(false);
  if (!report) return null;
  const blocked = data?.blocked.some((b) => b.did === did) ?? false;
  const set = async (on: boolean) => { setBusy(true); await act((s, tok) => s.api.setBlocked(tok, did, on)); setBusy(false); };
  return (
    <>
      <ErrorText error={error} />
      {blocked ? <Note>{`You blocked ${name}. You can’t write to each other, and what they write in groups is covered.`}</Note> : null}
      {person && data ? (blocked
        ? <Button label={`Unblock ${name}`} kind="link" full busy={busy} onPress={() => void set(false)} />
        : <ConfirmButton label={`Block ${name}`} full busy={busy} question={`Block ${name}? You can’t write to each other, and what they write in groups is covered. You can unblock them later.`} yes="Block" onConfirm={() => void set(true)} />) : null}
      <Button label={`Report ${name}`} kind="link" full onPress={() => report({ subject: 'person', did, what: name })} />
    </>
  );
}
