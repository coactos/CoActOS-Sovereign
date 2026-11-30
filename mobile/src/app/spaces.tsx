/** Lobby (P6): the Spaces you belong to, invitations (VICs), and founding a Space. */
import { useCallback, useState } from 'react';
import { Text, View } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { Body, Button, Card, ErrorText, Field, Screen, SectionTitle, useTheme } from '../ui';
import { spaces, type Invitation, type ParentVtn, type Space } from '../spaces';
import { connections, type Relationship } from '../connections';

export default function Lobby() {
  const t = useTheme();
  const [mine, setMine] = useState<Space[]>([]);
  const [invites, setInvites] = useState<Invitation[]>([]);
  const [parents, setParents] = useState<ParentVtn[]>([]);
  const [peers, setPeers] = useState<Relationship[]>([]);
  const [inviteTarget, setInviteTarget] = useState<Space | null>(null);
  const [inviteOobi, setInviteOobi] = useState<string | null>(null);
  const [newName, setNewName] = useState('');
  const [parentUuid, setParentUuid] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const reload = useCallback(() => {
    void (async () => {
      try {
        setMine(await spaces.list());
        setInvites(await spaces.invitations());
        setParents(await spaces.parents());
        setPeers(await connections.list());
      } catch (e) { setError((e as Error).message); }
    })();
  }, []);
  useFocusEffect(reload);

  const accept = async (inv: Invitation) => {
    setBusy(true); setError(null); setMessage(null);
    try {
      await spaces.accept(inv.uuid);
      setMessage('Joined — your membership credential (VMC) was issued.');
      reload();
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };
  const decline = async (inv: Invitation) => {
    setError(null); setMessage(null);
    try { await spaces.decline(inv.uuid); reload(); } catch (e) { setError((e as Error).message); }
  };
  const invite = async (s: Space, peer: Relationship) => {
    if (!s.did) return;
    setBusy(true); setError(null); setMessage(null); setInviteOobi(null);
    try {
      const out = await spaces.invite(s.did, { subjectDid: peer.remoteDid, subjectName: peer.remoteName ?? undefined });
      setInviteTarget(null);
      if (out?.error) setError(out.error);
      else if (out?.oobi) { setInviteOobi(out.oobi); setMessage(`Invitation issued to ${peer.remoteName ?? peer.remoteDid}.`); }
      else setMessage('Invitation issued.');
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };
  const create = async () => {
    if (!parentUuid) { setError('Choose an organization to found the Space in.'); return; }
    setBusy(true); setError(null); setMessage(null);
    try {
      const candidates = await spaces.adminCandidates();
      await spaces.create({
        name: newName.trim(), kind: 'vtc',
        adminUuids: [candidates[0]?.identityUuid].filter(Boolean) as string[],
        parentCommunityUuid: parentUuid,
      });
      setNewName(''); setMessage('Space founded — a VTC was created and your membership credential issued.');
      reload();
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };

  return (
    <Screen title="Lobby">
      <ErrorText error={error} />
      {message ? <Body>{message}</Body> : null}

      <SectionTitle>Invitations</SectionTitle>
      {invites.length === 0 ? <Body muted>No invitations.</Body> : null}
      {invites.map((inv) => (
        <Card key={inv.uuid}>
          <Text style={{ color: t.fg, fontSize: 16, fontWeight: '600' }}>{inv.communityName ?? 'A Space'}</Text>
          <Body muted>Accepting issues your membership credential and joins you to this Space.</Body>
          <View style={{ flexDirection: 'row', gap: 16, marginTop: 8 }}>
            <Button label="Accept" kind="secondary" onPress={() => accept(inv)} busy={busy} />
            <Button label="Decline" kind="link" onPress={() => decline(inv)} />
          </View>
        </Card>
      ))}

      <SectionTitle>Your Spaces</SectionTitle>
      {mine.length === 0 ? <Body muted>You are not in any Space yet.</Body> : null}
      {mine.map((s) => (
        <Card key={s.uuid}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
            <View style={{ flexShrink: 1 }}>
              <Text style={{ color: t.fg, fontSize: 16, fontWeight: '600' }}>{s.name}</Text>
              {s.myRole ?? s.role ? <Text style={{ color: t.muted, fontSize: 12 }}>{s.myRole ?? s.role}</Text> : null}
            </View>
            <Button label="Invite" kind="secondary" onPress={() => { setInviteTarget(s); setInviteOobi(null); setError(null); }} />
          </View>
          {inviteTarget?.uuid === s.uuid ? (
            <View style={{ marginTop: 8 }}>
              {peers.length === 0
                ? <Body muted>You have no connections yet. Connect with the person first (Connections), then invite them.</Body>
                : (
                  <>
                    <Body muted>Invite someone you are connected to:</Body>
                    {peers.map((p) => (
                      <Button key={p.remoteDid} label={p.remoteName ?? p.remoteDid.slice(0, 28)} kind="secondary" onPress={() => invite(s, p)} busy={busy} />
                    ))}
                  </>
                )}
            </View>
          ) : null}
        </Card>
      ))}
      {inviteOobi ? (
        <Card>
          <Body muted>Send this to them — it is the invitation credential they redeem:</Body>
          <Text selectable style={{ color: t.fg, fontSize: 12 }}>{inviteOobi}</Text>
        </Card>
      ) : null}

      <SectionTitle>Create a Space</SectionTitle>
      {parents.length === 0 ? (
        <Body muted>Founding a Space needs an organization (a CoActOS server / VTN). Deploy or join one first.</Body>
      ) : (
        <>
          <Body muted>Found a new Space in one of your organizations. You become its founding admin — a VTC is created and your membership credential issued.</Body>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 8 }}>
            {parents.map((p) => <Button key={p.uuid} label={p.name} kind="secondary" onPress={() => setParentUuid(p.uuid)} />)}
          </View>
          {parentUuid ? <Body muted>In: {parents.find((p) => p.uuid === parentUuid)?.name}</Body> : null}
          <Field label="Space name" value={newName} onChangeText={setNewName} />
          <Button label="Found the Space" onPress={create} busy={busy} disabled={!newName.trim() || !parentUuid} />
        </>
      )}

      <Body muted style={{ marginTop: 12, fontSize: 13 }}>
        A Space is a group with its own governance. You invite people you are already connected to (a VRC). The
        invitation is a verifiable credential (a VIC); accepting it issues their membership (a VMC). There is no
        self-join — membership is always issued by the Space. These are the Decentralized Trust Graph credential
        types the trust stack issues under the ToIP framework, not this app.
      </Body>
    </Screen>
  );
}
