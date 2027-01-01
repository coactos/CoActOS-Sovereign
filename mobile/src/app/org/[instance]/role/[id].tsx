/** A role: what it is, who holds it, offers and interest. */
import { useState } from 'react';
import { Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useOrg } from '../../../../org-context';
import { useLoad } from '../../../../use-load';
import { IS_WEB, orgParam } from '../../../../session';
import { ROLE_ACTIONS, SKILL_LEVEL_LABELS } from '@coactos/client-core';
import { BoardIcon } from '../../../../icons';
import { RoleRequestCard } from '../../../../role-request-card';
import { PERIOD_LABEL, money, spendingLeft, toMinor } from '../../../../role-words';
import { Actions, Badge, Body, Button, ConfirmButton, Card, ErrorText, Field, PersonPicker, Row, Screen, SectionTitle, useTheme } from '../../../../ui';

/** Today where the person is, as YYYY-MM-DD. */
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

export default function Role() {
  const t = useTheme();
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id: string }>();
  const { me } = useOrg();
  const { data, error, act, session } = useLoad(async (s, tok) => {
    const detail = await s.api.role(tok, id);
    const people = detail.role.circleId ? (await s.api.circle(tok, detail.role.circleId)).members : (await s.api.members(tok)).members;
    // An organization on an older version knows nothing of limits, required skills or a role's tasks.
    const canHire = detail.can.assign && Boolean((await s.api.agents(tok).catch(() => null))?.hosting?.slots);
    return {
      ...detail, people, canHire, spending: detail.spending ?? null, tasks: detail.tasks ?? [], requests: detail.requests ?? [], skillHolders: detail.skillHolders ?? [],
      role: { ...detail.role, requiredSkills: detail.role.requiredSkills ?? [], approvals: detail.role.approvals ?? [] },
    };
  }, [id]);
  const [offering, setOffering] = useState(false);
  const [archiving, setArchiving] = useState(false);
  const [message, setMessage] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const [spendNotice, setSpendNotice] = useState<string | null>(null);
  const base = session ? `/org/${orgParam(session.instance)}` : '';
  const toSign = (ceremonyId: string) => router.push(`${base}/sign/${ceremonyId}` as never);

  /** Prepare the offer; on the phone, go straight to signing it. */
  const offer = (did: string) => void act(async (s, tok) => {
    const d = await s.api.offerRole(tok, id, did);
    setOffering(false);
    if (IS_WEB) setNotice('Offer prepared. Sign it in the CoActOS app on your phone to send it.');
    else toSign(d.offer.ceremonyId);
  });

  if (!data) return <Screen title="Role" onBack={() => router.back()}><ErrorText error={error} /></Screen>;
  const { role, assignments, interests, can, spending, tasks, requests, skillHolders, canHire } = data;
  const mine = assignments.find((a) => a.did === me?.did && (a.status === 'draft' || a.status === 'offered' || a.status === 'accepted'));
  const holders = assignments.filter((a) => a.status === 'accepted').length;
  const myInterest = interests.find((i) => i.did === me?.did && i.status === 'open');
  const open = assignments.filter((a) => a.status === 'draft' || a.status === 'offered' || a.status === 'accepted');
  const signedBy = (a: (typeof assignments)[number]) => a.signatures.filter((x) => x.signedAt && !x.revokedAt).map((x) => x.displayName);
  const offerable = data.people.filter((p) => !open.some((a) => a.did === p.did));
  /** "Has: Food safety (Expert)" for someone who shows a skill the role needs. */
  const skillsOf = (did: string) => skillHolders.filter((s) => s.did === did).map((s) => `${s.skill} (${SKILL_LEVEL_LABELS[s.level]}${s.enough ? '' : ', less than it needs'})`).join(', ');

  return (
    <Screen title={role.name} onBack={() => router.back()}>
      <View style={{ flexDirection: 'row', marginBottom: 12 }}>
        <Badge label={role.circleName ?? 'Organization-wide'} />
        {role.archived ? <Badge label="Archived" tone="danger" /> : null}
      </View>
      {role.purpose ? <Body>{role.purpose}</Body> : null}
      {role.responsibilities.length ? (
        <><SectionTitle>Responsibilities</SectionTitle>{role.responsibilities.map((r, i) => <Body key={i} style={{ marginBottom: 4 }}>• {r}</Body>)}</>
      ) : null}
      {role.accountabilities.length ? (
        <><SectionTitle>Accountabilities</SectionTitle>{role.accountabilities.map((r, i) => <Body key={i} style={{ marginBottom: 4 }}>• {r}</Body>)}</>
      ) : null}
      {role.decisionRights ? <><SectionTitle>Decision rights</SectionTitle><Body>{role.decisionRights}</Body></> : null}
      {role.requiredSkills.length ? (
        <>
          <SectionTitle>Skills it needs</SectionTitle>
          {role.requiredSkills.map((s) => {
            const enough = skillHolders.filter((h) => h.skill === s.name && h.enough);
            return (
              <Body key={s.name} style={{ marginBottom: 4 }}>
                • {s.name}{s.level ? ` (${SKILL_LEVEL_LABELS[s.level]} or above)` : ''}{enough.length ? `: ${enough.map((h) => h.displayName).join(', ')}` : ''}
              </Body>
            );
          })}
        </>
      ) : null}
      {role.spendingAuthority ? (
        <>
          <SectionTitle>Spending authority</SectionTitle>
          <Body>
            {PERIOD_LABEL[role.spendingCapPeriod]} limit of {money(role.spendingCapMinor ?? 0, role.spendingCapCurrency)}, counted against the budget of {role.circleName ?? 'the organization'}. An expense above it needs approval.
          </Body>
          {spending ? <Body muted>{spendingLeft(spending, role.spendingCapPeriod)}.</Body> : null}
          {can.spend ? <SpendForm currency={role.spendingCapCurrency} save={(x) => act(async (s, tok) => {
            const r = await s.api.createTransaction(tok, { circleId: role.circleId, roleId: role.id, kind: 'expense', ...x });
            setSpendNotice(r.request ? 'Not recorded yet: it is waiting for approval.' : 'Expense recorded.');
          })} /> : null}
          {spendNotice ? <Body style={{ marginTop: 8 }}>{spendNotice}</Body> : null}
        </>
      ) : null}
      {role.approvals.length ? (
        <>
          <SectionTitle>Always asks for approval</SectionTitle>
          {ROLE_ACTIONS.filter((a) => role.approvals.includes(a.action)).map((a) => <Body key={a.action} style={{ marginBottom: 4 }}>• {a.label}</Body>)}
        </>
      ) : null}
      {requests.length ? <SectionTitle>Waiting for approval</SectionTitle> : null}
      {requests.map((r) => <RoleRequestCard key={r.id} request={r} act={act} />)}
      {tasks.length ? <SectionTitle>Its tasks</SectionTitle> : null}
      {tasks.map((x) => (
        <Row key={x.id} icon={<BoardIcon color={t.accent} size={20} />} title={x.name} subtitle={`${x.status}${x.dueDate ? ` · due ${x.dueDate.slice(0, 10)}` : ''}`}
          onPress={() => router.push(`${base}/task/${x.id}?circleId=${x.circleId ?? 'org'}` as never)} />
      ))}
      <ErrorText error={error} />

      {mine?.status === 'offered' ? (
        <Card>
          <Text style={{ color: t.fg, fontWeight: '600' }}>This role was offered to you by {mine.offeredBy}</Text>
          {mine.note ? <Body muted style={{ marginTop: 4 }}>“{mine.note}”</Body> : null}
          <Body muted style={{ marginTop: 4, marginBottom: 0 }}>
            {IS_WEB ? 'To accept, sign it in the CoActOS app on your phone.' : 'You accept by signing it with your identity.'}
          </Body>
          <Actions>
            {IS_WEB || !mine.ceremonyId ? null : <Button label="Review and sign" onPress={() => toSign(mine.ceremonyId!)} />}
            <Button label="Decline" kind="secondary" onPress={() => void act((s, tok) => s.api.respondToRoleOffer(tok, mine.id, false))} />
          </Actions>
        </Card>
      ) : null}

      <SectionTitle>Held by</SectionTitle>
      {role.holders.length === 0 ? <Body muted>Nobody holds this role yet.</Body> : null}
      {assignments.filter((a) => a.status === 'accepted').map((a) => (
        <View key={a.id} style={{ paddingVertical: 8, borderBottomWidth: 0.5, borderColor: t.border }}>
          <Text style={{ color: t.fg, fontSize: 16 }}>{a.displayName}{a.did === me?.did ? '  (you)' : role.holders.some((h) => h.did === a.did && h.agent) ? '  (AI agent)' : ''}</Text>
          <Text style={{ color: t.muted, fontSize: 14 }}>since {new Date(a.respondedAt!).toLocaleDateString()}</Text>
          {signedBy(a).length ? <Text style={{ color: t.ok, fontSize: 14 }}>✓ Signed by {signedBy(a).join(' and ')}</Text> : null}
          {can.assign || a.did === me?.did ? (
            <ConfirmButton label={a.did === me?.did ? 'Step down' : 'End this assignment'}
              question={a.did === me?.did ? 'Step down from this role? You lose what it lets you do. To have it again, it has to be given to you again.' : `End this role for ${a.displayName}? They lose what it lets them do.`}
              yes={a.did === me?.did ? 'Step down' : 'End it'} onConfirm={() => void act((s, tok) => s.api.endRoleAssignment(tok, a.id))} />
          ) : null}
        </View>
      ))}
      {assignments.filter((a) => a.status === 'draft' || (a.status === 'offered' && a.did !== me?.did)).map((a) => {
        const myTurn = a.waitingFor?.did === me?.did && a.ceremonyId;
        return (
          <View key={a.id} style={{ marginTop: 6 }}>
            <Text style={{ color: t.muted }}>
              {a.status === 'draft'
                ? `Offer to ${a.did === me?.did ? 'you' : a.displayName} is waiting for ${myTurn ? 'your' : `${a.waitingFor?.displayName ?? a.offeredBy}’s`} signature`
                : `Offered to ${a.displayName}, waiting for ${data.people.some((p) => p.did === a.did && p.agent) ? 'the agent' : 'them'} to sign`}
            </Text>
            <View style={{ flexDirection: 'row', gap: 16 }}>
              {myTurn && !IS_WEB ? <Button label="Sign the offer" kind="link" onPress={() => toSign(a.ceremonyId!)} /> : null}
              {myTurn && IS_WEB ? <Text style={{ color: t.muted, fontSize: 14, marginTop: 4 }}>Sign it in the CoActOS app on your phone.</Text> : null}
              {can.assign || a.offeredBy === me?.displayName ? (
                <Button label="Withdraw" kind="link" onPress={() => void act((s, tok) => s.api.endRoleAssignment(tok, a.id))} />
              ) : null}
            </View>
          </View>
        );
      })}
      {notice ? <Body muted style={{ marginTop: 8 }}>{notice}</Body> : null}

      {can.assign && !role.archived ? (
        offering ? (
          <>
            {skillHolders.length ? <Body muted>{offerable.filter((p) => skillsOf(p.did)).map((p) => `${p.displayName}: ${skillsOf(p.did)}`).join('\n')}</Body> : null}
            <PersonPicker people={offerable} emptyText="Everyone eligible already holds or has been offered this role."
              onPick={offer} />
            <Button label="Cancel" kind="link" onPress={() => setOffering(false)} />
          </>
        ) : (
          <Actions>
            <Button label="Offer this role to someone" kind="secondary" onPress={() => setOffering(true)} />
            {canHire ? <Button label="Hire an AI agent for it" kind="secondary" onPress={() => router.push(`${base}/hire?roleId=${encodeURIComponent(id)}` as never)} /> : null}
          </Actions>
        )
      ) : null}

      {!mine && !role.archived ? (
        myInterest ? (
          <Card>
            <Text style={{ color: t.fg }}>You told the admins you’re interested.</Text>
            <Button label="Withdraw" kind="link" onPress={() => void act((s, tok) => s.api.withdrawRoleInterest(tok, myInterest.id))} />
          </Card>
        ) : (
          <>
            <SectionTitle>Interested?</SectionTitle>
            <Field label="A note for the admins (optional)" value={message} onChangeText={setMessage} multiline />
            <Button label="I’m interested in this role" kind="secondary" onPress={() => void act((s, tok) => s.api.expressRoleInterest(tok, id, message)).then(() => setMessage(''))} />
          </>
        )
      ) : null}

      {can.assign && interests.some((i) => i.status === 'open') ? (
        <>
          <SectionTitle>Interested people</SectionTitle>
          {interests.filter((i) => i.status === 'open').map((i) => (
            <Card key={i.id}>
              <Text style={{ color: t.fg, fontWeight: '600' }}>{i.displayName}</Text>
              {skillsOf(i.did) ? <Body muted style={{ marginTop: 4 }}>{skillsOf(i.did)}</Body> : null}
              {i.message ? <Body muted style={{ marginTop: 4 }}>“{i.message}”</Body> : null}
              <Actions>
                <Button label="Offer the role" kind="link" onPress={() => void act((s, tok) => s.api.offerRole(tok, id, i.did))} />
                <Button label="Decline" kind="link" onPress={() => void act((s, tok) => s.api.declineRoleInterest(tok, i.id))} />
              </Actions>
            </Card>
          ))}
        </>
      ) : null}

      {me?.isOrgAdmin && role.circleId && !can.assign && !can.define && !role.archived ? (
        <Body muted style={{ marginTop: 12 }}>This role belongs to {role.circleName}. Its own admins offer, change and end its roles; being an organization admin isn’t enough.</Body>
      ) : null}
      {can.define && !role.archived ? (
        <>
          <Button label="Edit this role" kind="secondary" onPress={() => router.push(`${base}/edit-role/${id}` as never)} />
          {/* Last on the page, away from editing. */}
          <View style={{ marginTop: 24 }}>
            {archiving ? (
              <>
                <Body>{holders ? `${holders === 1 ? 'One person holds' : `${holders} people hold`} this role. It ends for them right away, and so do open offers and requests.` : 'Open offers and requests for this role end right away.'} An archived role can’t be brought back.</Body>
                <Actions even>
                  <Button label="Archive it" kind="danger" onPress={() => { setArchiving(false); void act((s, tok) => s.api.archiveRole(tok, id)); }} />
                  <Button label="Keep it" kind="secondary" onPress={() => setArchiving(false)} />
                </Actions>
              </>
            ) : <Button label="Archive this role" kind="link" onPress={() => setArchiving(true)} />}
          </View>
        </>
      ) : null}
    </Screen>
  );
}

/** An expense under this role. It is recorded if it fits the limit; otherwise it waits for approval. */
function SpendForm({ currency, save }: { currency: string; save: (x: { amountMinor: number; description: string; occurredOn: string }) => Promise<boolean> }) {
  const [open, setOpen] = useState(false);
  const [amount, setAmount] = useState('');
  const [description, setDescription] = useState('');
  const [date, setDate] = useState(today());
  const [busy, setBusy] = useState(false);
  const minor = toMinor(amount);
  if (!open) return <Button label="Record an expense" kind="secondary" onPress={() => setOpen(true)} />;
  return (
    <Card>
      <Field label={`Amount (${currency})`} value={amount} onChangeText={setAmount} keyboardType="decimal-pad" autoFocus />
      <Field label="What was it" value={description} onChangeText={setDescription} />
      <Field label="Date" value={date} onChangeText={setDate} placeholder="YYYY-MM-DD" />
      <Actions>
        <Button label="Save" busy={busy} disabled={!minor} onPress={() => {
          setBusy(true);
          void save({ amountMinor: minor!, description, occurredOn: date }).then((ok) => { if (ok) { setOpen(false); setAmount(''); setDescription(''); setDate(today()); } }).finally(() => setBusy(false));
        }} />
        <Button label="Cancel" kind="link" onPress={() => setOpen(false)} />
      </Actions>
    </Card>
  );
}
