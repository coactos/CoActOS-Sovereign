/** Lobby (P6): the Spaces you belong to, invitations (VICs), and founding a Space. */
import { useCallback, useState } from 'react';
import { Text, View } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { Body, Button, Card, ErrorText, Field, Screen, SectionTitle, useTheme } from '../ui';
import { spaces, petitions, type Invitation, type JoinPolicy, type JoinRequest, type ParentVtn, type Space } from '../spaces';
import { connections, type Relationship } from '../connections';
import { profile } from '../profile';

export default function Lobby() {
  const t = useTheme();
  const [mine, setMine] = useState<Space[]>([]);
  const [invites, setInvites] = useState<Invitation[]>([]);
  const [parents, setParents] = useState<ParentVtn[]>([]);
  const [peers, setPeers] = useState<Relationship[]>([]);
  const [myDid, setMyDid] = useState<string | null>(null);
  const [policies, setPolicies] = useState<Record<string, JoinPolicy>>({});
  const [requests, setRequests] = useState<Record<string, JoinRequest[]>>({});
  const [approvalsDraft, setApprovalsDraft] = useState<Record<string, string>>({});
  const [inviteTarget, setInviteTarget] = useState<Space | null>(null);
  const [inviteOobi, setInviteOobi] = useState<string | null>(null);
  const [inviteName, setInviteName] = useState('');
  const [inviteDid, setInviteDid] = useState('');
  const [newName, setNewName] = useState('');
  const [parentUuid, setParentUuid] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const reload = useCallback(() => {
    void (async () => {
      try {
        const list = await spaces.list();
        setMine(list);
        setInvites(await spaces.invitations());
        setParents(await spaces.parents());
        setPeers(await connections.list());
        setMyDid((await profile.identity())?.did ?? null);
        const pol: Record<string, JoinPolicy> = {};
        const req: Record<string, JoinRequest[]> = {};
        for (const sp of list) {
          pol[sp.uuid] = await petitions.policy(sp.uuid);
          req[sp.uuid] = await petitions.list(sp.uuid);
        }
        setPolicies(pol);
        setRequests(req);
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
  /** Issue an invitation to a DID. How the inviter knows the person governs how it is handled. */
  const inviteBy = async (s: Space, subjectDid: string, subjectName: string | undefined, note: string) => {
    if (!s.did) return;
    setBusy(true); setError(null); setMessage(null); setInviteOobi(null);
    try {
      const out = await spaces.invite(s.did, { subjectDid, subjectName });
      setInviteTarget(null); setInviteName(''); setInviteDid('');
      if (out?.error) setError(out.error);
      else if (out?.oobi) { setInviteOobi(out.oobi); setMessage(note); }
      else setMessage(note);
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };
  /** (1) Invite someone you hold a connection (VRC) with — direct. */
  const invitePeer = (s: Space, p: Relationship) =>
    inviteBy(s, p.remoteDid, p.remoteName ?? undefined, `Invitation issued to ${p.remoteName ?? p.remoteDid}.`);
  /** (2) Invite someone known only by an agent name — the Space's inviter rules apply. */
  const inviteByName = async (s: Space) => {
    const nameUri = inviteName.trim();
    if (!nameUri) return;
    setBusy(true); setError(null); setMessage(null);
    try {
      const found = await profile.resolveName(nameUri);
      if (!found?.did) { setError(`No identity found for “${nameUri}”.`); return; }
      await inviteBy(s, found.did, nameUri, `Invitation issued to ${nameUri} — a name-level invite, so the Space's inviter rules apply.`);
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };
  /** (3) Invite a person by their VTA DID — again subject to the Space's inviter rules. */
  const inviteByDid = (s: Space) => {
    const did = inviteDid.trim();
    if (did) void inviteBy(s, did, undefined, "Invitation issued — a DID-level invite, so the Space's inviter rules apply.");
  };

  const setPublicJoin = async (s: Space, on: boolean) => {
    setBusy(true); setError(null);
    try {
      const next = await petitions.setPolicy(s.uuid, { publicJoin: on });
      setPolicies((m) => ({ ...m, [s.uuid]: next }));
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };
  const saveApprovals = async (s: Space) => {
    const n = Number(approvalsDraft[s.uuid] ?? policies[s.uuid]?.approvalsNeeded ?? 3);
    if (!Number.isFinite(n) || n < 1) { setError('Approvals must be a positive whole number.'); return; }
    setBusy(true); setError(null);
    try {
      const next = await petitions.setPolicy(s.uuid, { approvalsNeeded: Math.floor(n) });
      setPolicies((m) => ({ ...m, [s.uuid]: next }));
      setMessage(`A petition to ${s.name} now needs ${next.approvalsNeeded} approval(s).`);
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };
  const approveJoin = async (s: Space, r: JoinRequest) => {
    if (!myDid) { setError('Your identity is not available yet.'); return; }
    setBusy(true); setError(null);
    try {
      const updated = await petitions.approve(r.uuid, myDid);
      setMessage(updated.status === 'approved'
        ? 'Petition approved — the Space may now issue the invitation.'
        : `Recorded your approval (${updated.approvals}/${policies[s.uuid]?.approvalsNeeded ?? 3}).`);
      reload();
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };
  const declineJoin = async (r: JoinRequest) => {
    setBusy(true); setError(null);
    try { await petitions.decline(r.uuid); reload(); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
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
              <Body muted>A connection (a VRC) is the strongest basis for an invite; a name- or DID-level invite follows the Space's inviter rules.</Body>
              <Body muted>People you are connected to:</Body>
              {peers.length === 0
                ? <Body muted>None yet — connect with someone first (Connections).</Body>
                : peers.map((p) => (
                  <Button key={p.remoteDid} label={p.remoteName ?? p.remoteDid.slice(0, 28)} kind="secondary" onPress={() => invitePeer(s, p)} busy={busy} />
                ))}
              <Field label="…or by agent name" value={inviteName} onChangeText={setInviteName} autoCapitalize="none" autoCorrect={false} placeholder="ada@riverside" />
              <Button label="Invite by name" kind="secondary" onPress={() => inviteByName(s)} busy={busy} disabled={!inviteName.trim()} />
              <Field label="…or by VTA DID" value={inviteDid} onChangeText={setInviteDid} autoCapitalize="none" autoCorrect={false} placeholder="did:scid:vh:1:…" />
              <Button label="Invite by DID" kind="secondary" onPress={() => inviteByDid(s)} busy={busy} disabled={!inviteDid.trim()} />
            </View>
          ) : null}

          {policies[s.uuid] ? (
            <View style={{ marginTop: 12 }}>
              <Body muted>
                {policies[s.uuid].publicJoin
                  ? `Anyone may petition to join; ${policies[s.uuid].approvalsNeeded} member(s) must approve a petition.`
                  : 'Invitation only — this Space takes no petitions from people it does not know.'}
              </Body>
              <View style={{ flexDirection: 'row', gap: 16, marginTop: 6 }}>
                <Button
                  label={policies[s.uuid].publicJoin ? 'Stop taking petitions' : 'Allow petitions'}
                  kind="link"
                  onPress={() => setPublicJoin(s, !policies[s.uuid].publicJoin)}
                  busy={busy}
                />
              </View>
              <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 8 }}>
                <View style={{ flex: 1 }}>
                  <Field
                    label="Approvals a petition needs"
                    value={approvalsDraft[s.uuid] ?? String(policies[s.uuid].approvalsNeeded)}
                    keyboardType="number-pad"
                    onChangeText={(v) => setApprovalsDraft((m) => ({ ...m, [s.uuid]: v }))}
                  />
                </View>
                <Button label="Save" kind="secondary" onPress={() => saveApprovals(s)} busy={busy} />
              </View>
              {(requests[s.uuid] ?? []).length > 0 ? <Body muted>Petitions awaiting a decision:</Body> : null}
              {(requests[s.uuid] ?? []).map((r) => (
                <View key={r.uuid} style={{ marginTop: 8 }}>
                  <Text style={{ color: t.fg }}>{r.requesterName ?? r.requesterDid}</Text>
                  <Text style={{ color: t.muted, fontSize: 12 }}>
                    {r.approvals}/{policies[s.uuid].approvalsNeeded} approvals{r.message ? ` · “${r.message}”` : ''}
                  </Text>
                  <View style={{ flexDirection: 'row', gap: 16, marginTop: 6 }}>
                    <Button label="Approve" kind="secondary" onPress={() => approveJoin(s, r)} busy={busy} />
                    <Button label="Decline" kind="link" onPress={() => declineJoin(r)} />
                  </View>
                </View>
              ))}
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
        A Space is a group with its own governance. A member invites people: someone they hold a connection (VRC) with,
        or someone known by agent name or DID — those invites follow the Space's inviter rules. A Space that exposes a
        public Join capability also takes petitions: a join request is not an invitation, and the Space's rules decide
        it (by default, three members approve). Accepting an invitation issues the membership. These are the
        Decentralized Trust Graph credential types the stack issues under the ToIP framework.
      </Body>
    </Screen>
  );
}
