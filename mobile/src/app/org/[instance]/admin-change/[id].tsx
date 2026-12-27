/** One proposed change of admins: what it says, who has agreed, and your own answer. */
import { useState } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { AdminChangeText } from '../../../../admin-change';
import { changeState } from '../../../../admin-words';
import { getDevice } from '../../../../device';
import { useOrg } from '../../../../org-context';
import { refreshPeople } from '../../../../people';
import { IS_WEB, orgParam } from '../../../../session';
import { useLoad } from '../../../../use-load';
import { Badge, Body, Button, ErrorText, Row, Screen, SectionTitle } from '../../../../ui';

export default function AdminChange() {
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id: string }>();
  const { me, reload: reloadMe } = useOrg();
  const { data, error, act, reload, session } = useLoad((s, tok) => s.api.adminChange(tok, id), [id]);
  const [busy, setBusy] = useState(false);
  const [signError, setSignError] = useState<string | null>(null);
  if (!data) return <Screen title="Change of admins" onBack={() => router.back()}><ErrorText error={error} /></Screen>;
  const c = data.change;
  const mine = c.you.canAccept || c.you.canApprove;
  const connect = c.you.canAccept && c.statement.rule.connection;

  const sign = async () => {
    setBusy(true); setSignError(null);
    try {
      const { client } = await getDevice();
      if (c.you.canAccept) await client.acceptAdminChange(session!.instance, id);
      else await client.signRequest(session!.instance, (await session!.api.approveAdminChange(await session!.token(), id)).ceremonyId);
      // Who is an admin may have changed, you included.
      void refreshPeople(session!);
      await Promise.all([reload(), reloadMe()]);
    } catch (e) { setSignError((e as Error).message); } finally { setBusy(false); }
  };

  const close = (how: 'decline' | 'withdraw') => { setSignError(null); void act((s, tok) => s.api.closeAdminChange(tok, id, how)); };

  return (
    <Screen title={mine ? 'Review and sign' : 'Change of admins'} onBack={() => router.back()}>
      <AdminChangeText s={c.statement} />
      <Body>{changeState(c)}{c.status === 'open' ? `, until ${new Date(c.expiresAt).toLocaleDateString()}.` : '.'}</Body>
      {c.approvals.length ? <SectionTitle>Agreed and signed</SectionTitle> : null}
      {c.approvals.map((a) => (
        <Row key={a.did} title={`${a.displayName}${a.did === me?.did ? ' (you)' : ''}`} subtitle={new Date(a.at).toLocaleString()} trailing={c.status !== 'open' ? undefined : <Badge label={a.as === 'admin' ? 'Admin' : 'Member'} tone="ok" />} />
      ))}
      <ErrorText error={signError ?? error} />
      {connect ? (
        <>
          <Body muted>This organization asks you to show that you are connected with a current admin. When you accept, your phone shows it the connection that admin signed for you, and nothing about your other connections.</Body>
          <Button label="Connect with an admin first" kind="link" onPress={() => router.push(`/org/${orgParam(session!.instance)}/connect-member` as never)} />
        </>
      ) : null}
      {mine ? (IS_WEB ? <Body muted>Open the CoActOS app on your phone to sign this. Your identity stays on your phone.</Body> : (
        <>
          <Body muted>Signing uses your identity on this phone. Your signature is kept in the membership record.</Body>
          <Button label={c.you.canAccept ? 'Accept and sign' : c.change === 'step_down' ? 'Step down and sign' : 'Agree and sign'} busy={busy} onPress={() => void sign()} />
        </>
      )) : null}
      {c.you.canAccept ? <Button label="No, thank you" kind="secondary" disabled={busy} onPress={() => close('decline')} /> : null}
      {c.you.canWithdraw ? <Button label="Withdraw this proposal" kind="link" disabled={busy} onPress={() => close('withdraw')} /> : null}
    </Screen>
  );
}
