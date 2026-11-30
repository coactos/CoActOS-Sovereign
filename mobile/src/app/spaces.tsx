/**
 * Lobby (P6/P8): the Spaces you belong to, invitations (VICs), petitions, rule
 * changes to co-sign, and founding a Space **through an organization** — the Space
 * is a VTC inside that organization's VTN.
 */
import { useCallback, useState } from 'react';
import { Text, View } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import type { CircleSummary, Petition } from '@coactos/client-core';
import { Body, Button, Card, ErrorText, Field, Screen, SectionTitle, shortDid, useTheme } from '../ui';
import { TopTabs } from '../tabs';
import { spaces, petitions, type GovernanceProposal, type Invitation, type JoinRequest, type Space } from '../spaces';
import { connections, type Relationship } from '../connections';
import { profile } from '../profile';
import { inDeviceShell } from '../device-bridge';
import { orgParam } from '../session';

export default function Lobby() {
  const t = useTheme();
  const router = useRouter();
  const [mine, setMine] = useState<Space[]>([]);
  const [invites, setInvites] = useState<Invitation[]>([]);
  const [orgs, setOrgs] = useState<Array<{ url: string; orgName: string; vtnDid?: string | null }>>([]);
  const [orgSpaces, setOrgSpaces] = useState<Record<string, CircleSummary[]>>({});
  const [newNames, setNewNames] = useState<Record<string, string>>({});
  const [peers, setPeers] = useState<Relationship[]>([]);
  const [myDid, setMyDid] = useState<string | null>(null);
  const [requests, setRequests] = useState<Record<string, JoinRequest[]>>({});
  /**
   * The Spaces whose organization this device is signed into: for those, the instance is
   * canonical for petitions (P10/D-30) — the bar comes from the Space's own governance.
   */
  const [hosted, setHosted] = useState<Record<string, { instance: string; mode: 'petition' | 'invitation'; minApprovals: number | null; petitions: Petition[] }>>({});
  const [proposals, setProposals] = useState<GovernanceProposal[]>([]);
  const [inviteTarget, setInviteTarget] = useState<Space | null>(null);
  const [inviteOobi, setInviteOobi] = useState<string | null>(null);
  const [inviteName, setInviteName] = useState('');
  const [inviteDid, setInviteDid] = useState('');
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  /**
   * The organizations this device is signed into, and the Spaces (formal circles =
   * VTCs) inside each. A Space founded through an instance is parented to that
   * instance's VTN, which is what this list reflects.
   */
  const loadOrgs = useCallback(async () => {
    if (!inDeviceShell()) { setOrgs([]); setOrgSpaces({}); return; }
    const { shellClient, instances } = await import('../shell-client');
    const joined = instances.list().map((o) => ({ url: o.url, orgName: o.orgName, vtnDid: o.vtnDid ?? null }));
    setOrgs(joined);
    const byOrg: Record<string, CircleSummary[]> = {};
    for (const o of joined) {
      try {
        const c = shellClient();
        const token = await c.accessToken(o.url);
        const { circles } = await c.client(o.url).circles(token);
        byOrg[o.url] = circles.filter((x) => x.formality === 'formal' && !x.archived);
      } catch { byOrg[o.url] = []; }
    }
    setOrgSpaces(byOrg);
  }, []);

  /**
   * An organization's formal circle **is** the VTC, so it and a stack community can
   * be the same Space seen from two places. Match them by DID: the stack community's
   * `did` equals the circle's `vtcDid`.
   */
  const twins = (() => {
    const orgByUrl = new Map(orgs.map((o) => [o.url, o.orgName]));
    const circleOfSpace: Record<string, { instance: string; orgName: string; circleId: string }> = {};
    const matched = new Set<string>();
    for (const o of orgs) {
      for (const c of orgSpaces[o.url] ?? []) {
        const twin = mine.find((s) => Boolean(s.did) && s.did === c.vtcDid);
        if (twin) {
          matched.add(c.id);
          circleOfSpace[twin.uuid] = { instance: o.url, orgName: orgByUrl.get(o.url) ?? o.orgName, circleId: c.id };
        }
      }
    }
    return { circleOfSpace, matched };
  })();

  const reload = useCallback(() => {
    void (async () => {
      try {
        const list = await spaces.list();
        setMine(list);
        setInvites(await spaces.invitations());
        setPeers(await connections.list());
        setMyDid((await profile.identity())?.did ?? null);
        setProposals(await spaces.proposals());
        const req: Record<string, JoinRequest[]> = {};
        for (const sp of list) req[sp.uuid] = await petitions.list(sp.uuid);
        setRequests(req);
        await loadOrgs();
        // The server's view of the same Spaces: canonical petitions, and the Space's own bar.
        const onServer: typeof hosted = {};
        if (inDeviceShell()) {
          const { shellClient, instances } = await import('../shell-client');
          for (const o of instances.list()) {
            try {
              const c = shellClient();
              const token = await c.accessToken(o.url);
              const { circles } = await c.client(o.url).circles(token);
              for (const circle of circles.filter((x) => x.formality === 'formal' && !x.archived)) {
                const twin = list.find((s) => Boolean(s.did) && s.did === circle.vtcDid);
                if (!twin) continue;
                const [entry, view] = await Promise.all([
                  c.client(o.url).spaceListing(circle.id).catch(() => null),
                  c.client(o.url).spacePetitions(token, circle.id),
                ]);
                onServer[twin.uuid] = {
                  instance: o.url,
                  mode: entry?.join.mode ?? 'invitation',
                  minApprovals: entry?.join.minApprovals ?? null,
                  petitions: view.petitions.filter((p) => p.status === 'pending'),
                };
              }
            } catch { /* an organization we cannot reach simply has no server view */ }
          }
        }
        setHosted(onServer);
      } catch (e) { setError((e as Error).message); }
    })();
  }, [loadOrgs]);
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

  /**
   * A petition row as the Lobby shows it: from the **Space's own server** when this
   * device is signed into the organization hosting that Space (canonical, and its bar is
   * the Space's rule), otherwise this device's mirror of it.
   */
  const petitionRows = (s: Space) => {
    const srv = hosted[s.uuid];
    if (srv) {
      return srv.petitions.map((p) => ({
        id: p.id, name: p.requesterName || shortDid(p.requesterDid), message: p.message,
        count: p.endorsements.length, threshold: p.threshold as number | null, onServer: true,
      }));
    }
    return (requests[s.uuid] ?? []).map((r) => ({
      id: r.uuid, name: r.requesterName ?? shortDid(r.requesterDid), message: r.message ?? '',
      count: r.endorsements, threshold: null as number | null, onServer: false,
    }));
  };

  /**
   * Endorse a petition. On the Space's server the bar is the **Space's own rule**, read
   * from its governance, and reaching it admits the person through their membership
   * credential (D-30). A Space that exists only on this device keeps the app-only mirror,
   * where the Space still decides (D-16).
   */
  const endorseJoin = async (s: Space, row: { id: string; name: string }) => {
    setBusy(true); setError(null); setMessage(null);
    try {
      const srv = hosted[s.uuid];
      if (srv) {
        const { shellClient } = await import('../shell-client');
        const out = await shellClient().engine().endorsePetition(srv.instance, row.id);
        setMessage(out.admitted
          ? `That was the last endorsement the Space needed, so it admitted ${row.name} — with its membership credential.`
          : `${out.endorsements.length} of ${out.threshold} endorsements so far. The Space's own rule sets that number.`);
        reload();
        return;
      }
      if (!myDid) { setError('Your identity is not available yet.'); return; }
      const updated = await petitions.endorse(row.id, myDid);
      setMessage(`${updated.endorsements} endorsement(s) recorded on this device — the Space holds the canonical petition and decides it.`);
      reload();
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };
  const declineJoin = async (s: Space, row: { id: string }) => {
    setBusy(true); setError(null); setMessage(null);
    try {
      const srv = hosted[s.uuid];
      if (srv) {
        const { shellClient } = await import('../shell-client');
        await shellClient().engine().declinePetition(srv.instance, row.id);
      } else {
        await petitions.decline(row.id);
      }
      reload();
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };
  /** Co-sign a pending change to a Space's rules (its governance). */
  const coSign = async (p: GovernanceProposal) => {
    setBusy(true); setError(null);
    try {
      const out = await spaces.approveProposal(p.proposalId);
      setMessage(out?.success ? 'Recorded your co-signature on the rule change.' : (out?.error ?? 'Could not co-sign.'));
      reload();
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };
  /**
   * Found a Space **through an organization**: create the group on the instance,
   * then make it formal. The instance parents the resulting VTC to **its own VTN**,
   * so the Space is a VTC inside that organization (never an orphan community).
   */
  const foundSpace = async (o: { url: string; orgName: string; vtnDid?: string | null }) => {
    const name = (newNames[o.url] ?? '').trim();
    if (!name) { setError('Give the Space a name.'); return; }
    setBusy(true); setError(null); setMessage(null);
    try {
      const { shellClient } = await import('../shell-client');
      const c = shellClient();
      const token = await c.accessToken(o.url);
      const { circle } = await c.client(o.url).createCircle(token, { name, kind: 'team' });
      await c.engine().formalizeGroup(o.url, circle.id);
      setNewNames((m) => ({ ...m, [o.url]: '' }));
      setMessage(
        `Space founded — “${name}” is now a VTC inside ${o.orgName}`
        + `${o.vtnDid ? ` (VTN ${shortDid(o.vtnDid)})` : ''}, and its members hold their own membership credentials.`,
      );
      await loadOrgs();
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };

  return (
    <Screen title="Lobby">
      <TopTabs active="lobby" />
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
              {twins.circleOfSpace[s.uuid]
                ? <Text style={{ color: t.muted, fontSize: 11 }}>hosted by {twins.circleOfSpace[s.uuid].orgName}</Text>
                : null}
            </View>
            <View style={{ flexDirection: 'row', gap: 12, alignItems: 'center' }}>
              <Button
                label="Open"
                kind="secondary"
                onPress={() => {
                  const twin = twins.circleOfSpace[s.uuid];
                  router.push(
                    (twin
                      ? `/space/${s.uuid}?org=${orgParam(twin.instance)}&circle=${encodeURIComponent(twin.circleId)}`
                      : `/space/${s.uuid}`) as never,
                  );
                }}
              />
              <Button label="Invite" kind="secondary" onPress={() => { setInviteTarget(s); setInviteOobi(null); setError(null); }} />
            </View>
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

          {petitionRows(s).length > 0 ? (
            <View style={{ marginTop: 12 }}>
              <Body muted>
                {hosted[s.uuid]
                  ? `Petitions to join, recorded on this Space's own server. How many endorsements are enough is the Space's own rule${hosted[s.uuid].minApprovals ? ` (${hosted[s.uuid].minApprovals})` : ''}, and reaching it admits the person.`
                  : 'Petitions to join, mirrored on this device. The Space holds the canonical petition and decides it.'}
              </Body>
              {petitionRows(s).map((r) => (
                <View key={r.id} style={{ marginTop: 8 }}>
                  <Text style={{ color: t.fg }}>{r.name}</Text>
                  <Text style={{ color: t.muted, fontSize: 12 }}>
                    {r.count} endorsement(s){r.threshold ? ` of ${r.threshold}` : ''}{r.message ? ` · “${r.message}”` : ''}
                  </Text>
                  <View style={{ flexDirection: 'row', gap: 16, marginTop: 6 }}>
                    <Button label="Endorse" kind="secondary" onPress={() => endorseJoin(s, r)} busy={busy} />
                    <Button label="Decline" kind="link" onPress={() => declineJoin(s, r)} />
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

      <SectionTitle>Rule changes</SectionTitle>
      {proposals.length === 0 ? (
        <Body muted>A Space's rules live on the Space. No changes are waiting for co-signatures right now.</Body>
      ) : (
        proposals.map((p) => (
          <Card key={p.proposalId}>
            <Text style={{ color: t.fg }}>A change to this Space's rules ({p.scope})</Text>
            <Text style={{ color: t.muted, fontSize: 12 }}>
              {p.verifiedApproverCount ?? p.approvalCount ?? 0}/{p.requiredApproverCount} co-signatures
            </Text>
            <View style={{ flexDirection: 'row', gap: 16, marginTop: 8 }}>
              <Button label="Co-sign" kind="secondary" onPress={() => coSign(p)} busy={busy} />
            </View>
          </Card>
        ))
      )}

      <SectionTitle>Spaces on your organizations</SectionTitle>
      {orgs.length === 0 ? (
        <Body muted>
          A Space is a VTC inside an organization (a VTN), so founding one needs a CoActOS server. Set up or join an
          organization first — from your identity.
        </Body>
      ) : (
        orgs.map((o) => (
          <Card key={o.url}>
            <Text style={{ color: t.fg, fontSize: 16, fontWeight: '600' }}>{o.orgName}</Text>
            <Text selectable style={{ color: t.muted, fontSize: 11, marginTop: 2 }}>
              {o.vtnDid ? `VTN ${shortDid(o.vtnDid)}` : 'organization'}
            </Text>
            {(orgSpaces[o.url] ?? []).filter((c) => !twins.matched.has(c.id)).length === 0
              ? <Body muted>{orgSpaces[o.url]?.length ? 'Every Space here is listed above.' : 'No Spaces here yet.'}</Body>
              : null}
            {(orgSpaces[o.url] ?? []).filter((c) => !twins.matched.has(c.id)).map((c) => (
              <View key={c.id} style={{ marginTop: 10 }}>
                <Text style={{ color: t.fg }}>{c.name}</Text>
                {c.vtcDid ? <Text selectable style={{ color: t.muted, fontSize: 11 }}>{shortDid(c.vtcDid)}</Text> : null}
                <Button
                  label="Open workspace"
                  kind="link"
                  onPress={() => router.push(`/space/${c.vtcDid ?? c.id}?org=${orgParam(o.url)}&circle=${encodeURIComponent(c.id)}` as never)}
                />
              </View>
            ))}
            <Field
              label="Name a new Space here"
              value={newNames[o.url] ?? ''}
              onChangeText={(v) => setNewNames((m) => ({ ...m, [o.url]: v }))}
            />
            <Button
              label="Found a Space"
              kind="secondary"
              onPress={() => foundSpace(o)}
              busy={busy}
              disabled={!(newNames[o.url] ?? '').trim()}
            />
            <Body muted style={{ fontSize: 12 }}>
              Founded inside this organization: a VTC under its VTN, with your own membership credential.
            </Body>
          </Card>
        ))
      )}

      <Body muted style={{ marginTop: 12, fontSize: 13 }}>
        A Space is a group with its own governance, and it always belongs to an organization: founded through an
        organization's server, it is a VTC inside that organization's VTN. A member invites people: someone they hold
        a connection (VRC) with, or someone known by agent name or DID — those invites follow the Space's inviter
        rules. A Space that exposes a public Join capability also takes petitions: a join request is not an invitation,
        and the Space's own governance decides it. Accepting an invitation issues the membership.
      </Body>
    </Screen>
  );
}
