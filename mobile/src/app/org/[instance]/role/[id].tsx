/** A role: what it is, who holds it, offers and interest. */
import { useState } from 'react';
import { Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useOrg } from '../../../../org-context';
import { useLoad } from '../../../../use-load';
import { IS_WEB, orgParam } from '../../../../session';
import { Badge, Body, Button, Card, ErrorText, Field, PersonPicker, Screen, SectionTitle, useTheme } from '../../../../ui';

const PERIOD_LABEL: Record<string, string> = { daily: 'Daily', weekly: 'Weekly', monthly: 'Monthly', quarterly: 'Quarterly', annually: 'Annually', one_time: 'One-time' };
function fmtMoney(minor: number | null, currency: string): string {
  if (minor === null || minor === undefined) return '—';
  return new Intl.NumberFormat(undefined, { style: 'currency', currency }).format(minor / 100);
}

export default function Role() {
  const t = useTheme();
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id: string }>();
  const { me } = useOrg();
  const { data, error, act, session } = useLoad(async (s, tok) => {
    const detail = await s.api.role(tok, id);
    const people = detail.role.circleId ? (await s.api.circle(tok, detail.role.circleId)).members : (await s.api.members(tok)).members;
    return { ...detail, people };
  }, [id]);
  const [offering, setOffering] = useState(false);
  const [message, setMessage] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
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
  const { role, assignments, interests, can } = data;
  const mine = assignments.find((a) => a.did === me?.did && (a.status === 'draft' || a.status === 'offered' || a.status === 'accepted'));
  const myInterest = interests.find((i) => i.did === me?.did && i.status === 'open');
  const open = assignments.filter((a) => a.status === 'draft' || a.status === 'offered' || a.status === 'accepted');
  const signedBy = (a: (typeof assignments)[number]) => a.signatures.filter((x) => x.signedAt && !x.revokedAt).map((x) => x.displayName);
  const offerable = data.people.filter((p) => !open.some((a) => a.did === p.did));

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
      {role.spendingAuthority ? (
        <>
          <SectionTitle>Spending authority</SectionTitle>
          <Body>
            {PERIOD_LABEL[role.spendingCapPeriod] ?? role.spendingCapPeriod} cap of {fmtMoney(role.spendingCapMinor, role.spendingCapCurrency)} — counts against this {role.circleName ?? 'organization'}’s budget.
          </Body>
        </>
      ) : null}
      <ErrorText error={error} />

      {mine?.status === 'offered' ? (
        <Card>
          <Text style={{ color: t.fg, fontWeight: '600' }}>This role was offered to you by {mine.offeredBy}</Text>
          {mine.note ? <Body muted style={{ marginTop: 4 }}>“{mine.note}”</Body> : null}
          <Body muted style={{ marginTop: 4, marginBottom: 0 }}>
            {IS_WEB ? 'To accept, sign it in the CoActOS app on your phone.' : 'You accept by signing it with your identity.'}
          </Body>
          <View style={{ flexDirection: 'row', gap: 12 }}>
            {IS_WEB || !mine.ceremonyId ? null : <View style={{ flex: 1 }}><Button label="Review and sign" onPress={() => toSign(mine.ceremonyId!)} /></View>}
            <View style={{ flex: 1 }}><Button label="Decline" kind="secondary" onPress={() => void act((s, tok) => s.api.respondToRoleOffer(tok, mine.id, false))} /></View>
          </View>
        </Card>
      ) : null}

      <SectionTitle>Held by</SectionTitle>
      {role.holders.length === 0 ? <Body muted>Nobody holds this role yet.</Body> : null}
      {assignments.filter((a) => a.status === 'accepted').map((a) => (
        <View key={a.id} style={{ paddingVertical: 8, borderBottomWidth: 0.5, borderColor: t.border }}>
          <Text style={{ color: t.fg, fontSize: 16 }}>{a.displayName}{a.did === me?.did ? '  (you)' : ''}</Text>
          <Text style={{ color: t.muted, fontSize: 13 }}>since {new Date(a.respondedAt!).toLocaleDateString()}</Text>
          {signedBy(a).length ? <Text style={{ color: t.ok, fontSize: 13 }}>✓ Signed by {signedBy(a).join(' and ')}</Text> : null}
          {can.assign || a.did === me?.did ? (
            <Button label={a.did === me?.did ? 'Step down' : 'End this assignment'} kind="link"
              onPress={() => void act((s, tok) => s.api.endRoleAssignment(tok, a.id))} />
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
                : `Offered to ${a.displayName}, waiting for them to sign`}
            </Text>
            <View style={{ flexDirection: 'row', gap: 16 }}>
              {myTurn && !IS_WEB ? <Button label="Sign the offer" kind="link" onPress={() => toSign(a.ceremonyId!)} /> : null}
              {myTurn && IS_WEB ? <Text style={{ color: t.muted, fontSize: 13, marginTop: 4 }}>Sign it in the CoActOS app on your phone.</Text> : null}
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
            <PersonPicker people={offerable} emptyText="Everyone eligible already holds or has been offered this role."
              onPick={offer} />
            <Button label="Cancel" kind="link" onPress={() => setOffering(false)} />
          </>
        ) : <Button label="Offer this role to someone" kind="secondary" onPress={() => setOffering(true)} />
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
              {i.message ? <Body muted style={{ marginTop: 4 }}>“{i.message}”</Body> : null}
              <View style={{ flexDirection: 'row', gap: 16 }}>
                <Button label="Offer the role" kind="link" onPress={() => void act((s, tok) => s.api.offerRole(tok, id, i.did))} />
                <Button label="Decline" kind="link" onPress={() => void act((s, tok) => s.api.declineRoleInterest(tok, i.id))} />
              </View>
            </Card>
          ))}
        </>
      ) : null}

      {me?.isOrgAdmin && role.circleId && !can.assign && !can.define && !role.archived ? (
        <Body muted style={{ marginTop: 12 }}>This role belongs to {role.circleName}. Its own admins offer, change and end its roles; being an organization admin isn’t enough.</Body>
      ) : null}
      {can.define && !role.archived ? (
        <Button label="Archive this role" kind="link" onPress={() => void act((s, tok) => s.api.archiveRole(tok, id))} />
      ) : null}
    </Screen>
  );
}
