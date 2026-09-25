/** A role: what it is, who holds it, offers and interest. */
import { useState } from 'react';
import { Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useOrg } from '../../../../org-context';
import { useLoad } from '../../../../use-load';
import { Badge, Body, Button, Card, ErrorText, Field, PersonPicker, Screen, SectionTitle, useTheme } from '../../../../ui';

export default function Role() {
  const t = useTheme();
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id: string }>();
  const { me } = useOrg();
  const { data, error, act } = useLoad(async (s, tok) => {
    const detail = await s.api.role(tok, id);
    const circle = detail.role.circleId ? await s.api.circle(tok, detail.role.circleId) : null;
    const people = circle ? circle.members : (await s.api.members(tok)).members;
    return { ...detail, circle, people };
  }, [id]);
  const [offering, setOffering] = useState(false);
  const [message, setMessage] = useState('');

  if (!data) return <Screen title="Role" onBack={() => router.back()}><ErrorText error={error} /></Screen>;
  const { role, assignments, interests, circle } = data;
  const canManage = Boolean(me?.isOrgAdmin) || Boolean(circle?.circle.youAreAdmin);
  const mine = assignments.find((a) => a.did === me?.did && (a.status === 'offered' || a.status === 'accepted'));
  const myInterest = interests.find((i) => i.did === me?.did && i.status === 'open');
  const open = assignments.filter((a) => a.status === 'offered' || a.status === 'accepted');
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
      <ErrorText error={error} />

      {mine?.status === 'offered' ? (
        <Card>
          <Text style={{ color: t.fg, fontWeight: '600' }}>This role was offered to you by {mine.offeredBy}</Text>
          {mine.note ? <Body muted style={{ marginTop: 4 }}>“{mine.note}”</Body> : null}
          <View style={{ flexDirection: 'row', gap: 12 }}>
            <View style={{ flex: 1 }}><Button label="Accept" onPress={() => void act((s, tok) => s.api.respondToRoleOffer(tok, mine.id, true))} /></View>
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
          {canManage || a.did === me?.did ? (
            <Button label={a.did === me?.did ? 'Step down' : 'End this assignment'} kind="link"
              onPress={() => void act((s, tok) => s.api.endRoleAssignment(tok, a.id))} />
          ) : null}
        </View>
      ))}
      {assignments.filter((a) => a.status === 'offered' && a.did !== me?.did).map((a) => (
        <Text key={a.id} style={{ color: t.muted, marginTop: 6 }}>Offered to {a.displayName}, waiting for an answer</Text>
      ))}

      {canManage && !role.archived ? (
        offering ? (
          <>
            <PersonPicker people={offerable} emptyText="Everyone eligible already holds or has been offered this role."
              onPick={(did) => void act((s, tok) => s.api.offerRole(tok, id, did)).then(() => setOffering(false))} />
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

      {canManage && interests.some((i) => i.status === 'open') ? (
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

      {canManage && !role.archived ? (
        <Button label="Archive this role" kind="link" onPress={() => void act((s, tok) => s.api.archiveRole(tok, id))} />
      ) : null}
    </Screen>
  );
}
