/**
 * Lobby (P6/P8): the Spaces you belong to, invitations (VICs), petitions, rule
 * changes to co-sign, and founding a Space **through an organization** — the Space
 * is a VTC inside that organization's VTN. Around them, everything the
 * selected organization does at its own level (org-functions.ts).
 */
import { useCallback, useEffect, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import { DEFAULT_SPACE_MODULES, SPACE_MODULES, type CircleSummary, type InstanceClient, type Me, type Petition } from '@coactos/client-core';
import { Actions, Body, Button, Card, CardTitle, EmptyState, ErrorText, Field, Fold, IconButton, ModuleRow, Row, SectionTitle, shortDid, useTheme } from '../ui';
import { TabScreen } from '../tabs';
import { OrgTiles } from '../org-tiles';
import { homeOf, PERSONAL_PLACE, placeFor } from '../place';
import { FormerOrg } from '../leaving';
import { isFormer } from '../leaving-words';
import { spaces, petitions, type Invitation, type JoinRequest, type Space } from '../spaces';
import { GroupsIcon, InfoIcon, PlusIcon, ScanIcon, SparkIcon } from '../icons';
import { connections, type Relationship } from '../connections';
import { profile } from '../profile';
import { inDeviceShell } from '../device-bridge';
import { browserClient, IS_WEB, knownOrgs, openOrg, orgParam, WEB_INSTANCE, type OrgSession } from '../session';
import { MemberChoices, setMemberChoices, type Picked } from '../member-choices';
import { currentOrg } from '../shell-client';
import { BackupNotice } from '../backup-notice';
import { VersionNotice } from '../version-notice';

export default function Lobby() {
  const t = useTheme();
  const router = useRouter();
  const [mine, setMine] = useState<Space[]>([]);
  const [invites, setInvites] = useState<Invitation[]>([]);
  const [orgs, setOrgs] = useState<Array<{ url: string; orgName: string; vtnDid?: string | null }>>([]);
  const [orgSpaces, setOrgSpaces] = useState<Record<string, CircleSummary[]>>({});
  const [newNames, setNewNames] = useState<Record<string, string>>({});
  /** Modules selected for each org's next Space, chosen at founding time. */
  const [selectedModules, setSelectedModules] = useState<Record<string, Set<string>>>({});
  const [peers, setPeers] = useState<Relationship[]>([]);
  const [myDid, setMyDid] = useState<string | null>(null);
  const [requests, setRequests] = useState<Record<string, JoinRequest[]>>({});
  /**
   * The Spaces whose organization this device is signed into: for those, the instance is
   * canonical for petitions (P10/D-30) — the bar comes from the Space's own governance.
   */
  const [hosted, setHosted] = useState<Record<string, { instance: string; mode: 'petition' | 'invitation'; minApprovals: number | null; petitions: Petition[] }>>({});
  /** Informal top-level circles (Space drafts awaiting formalization). */
  const [pending, setPending] = useState<Array<{ circleId: string; name: string; instance: string; orgName: string }>>([]);
  const [showOrgs, setShowOrgs] = useState(false);
  const [found, setFound] = useState(false);
  /** Where the new Space is being made, and what its members may do there. */
  const [asking, setAsking] = useState<OrgSession | null>(null);
  const [picked, setPicked] = useState<Picked>({});
  const [inviteTarget, setInviteTarget] = useState<Space | null>(null);
  const [inviteOobi, setInviteOobi] = useState<string | null>(null);
  const [inviteDid, setInviteDid] = useState('');
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const place = placeFor(currentOrg.get(), orgs);
  const activeUrl = place.kind === 'org' ? place.org.url : null;
  useEffect(() => {
    setAsking(null); setPicked({});
    if (!found || !activeUrl) return;
    let here = true;
    openOrg(activeUrl).then((s) => { if (here) setAsking(s); }, () => { /* creating says what is wrong */ });
    return () => { here = false; };
  }, [found, activeUrl]);
  const [activeMeta, setActiveMeta] = useState<{ url: string; me: Me; ai: boolean } | null>(null);
  /** Goes up when an organization is taken off this phone, so that the pull-down reads the list again. */
  const [forgotten, setForgotten] = useState(0);
  const [unreachable, setUnreachable] = useState<string | null>(null);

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
    const drafts: Array<{ circleId: string; name: string; instance: string; orgName: string }> = [];
    for (const o of joined) {
      try {
        const c = shellClient();
        const token = await c.accessToken(o.url);
        const { circles } = await c.client(o.url).circles(token);
        byOrg[o.url] = circles.filter((x) => x.formality === 'formal' && !x.archived && !x.parentId);
        for (const x of circles) {
          if (x.formality === 'informal' && !x.archived && !x.parentId && x.youAreAdmin) {
            drafts.push({ circleId: x.id, name: x.name, instance: o.url, orgName: o.orgName });
          }
        }
      } catch { byOrg[o.url] = []; }
    }
    setOrgSpaces(byOrg);
    setPending(drafts);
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

  /**
   * An organization's formal Spaces the device has not materialized locally yet (P11):
   * shown straight from the server's circles, so a Space found on any device appears
   * immediately in this Lobby. Opening one uses the org group screen.
   */
  const serverSpaces = (() => {
    const out: Array<{ circleId: string; name: string; instance: string; orgName: string }> = [];
    for (const o of orgs) {
      for (const c of orgSpaces[o.url] ?? []) {
        if (twins.matched.has(c.id)) continue;
        out.push({ circleId: c.id, name: c.name, instance: o.url, orgName: o.orgName });
      }
    }
    return out;
  })();

  // Scope the Lobby to the currently selected organization.
  const visibleMine = mine.filter((s) => {
    const twin = twins.circleOfSpace[s.uuid];
    return !twin || twin.instance === activeUrl;
  });
  const visibleServerSpaces = serverSpaces.filter((s) => s.instance === activeUrl);
  const visiblePending = pending.filter((p) => p.instance === activeUrl);

  const reload = useCallback(() => {
    // With the Personal Space selected there is no organization to show a Lobby for.
    if (!IS_WEB && homeOf(currentOrg.get()) !== '/spaces') { router.replace('/personal'); return; }
    void (async () => {
      try {
        // Nor is there one before the first organization: the Personal Space says how to find it.
        if (!IS_WEB && !(await knownOrgs()).length && !(await spaces.list()).length && !(await spaces.invitations()).length) { router.replace('/personal' as never); return; }
        if (IS_WEB) {
          // A linked browser has one organization: the page's instance. Its formal
          // circles are its Spaces. The Personal Space stays on the phone.
          const c = await browserClient();
          if (!(await c.linked())) { router.replace('/link' as never); return; }
          const token = await c.accessToken();
          const { circles } = await c.api.circles(token);
          const info = await c.api.info();
          const formal = circles.filter((x) => x.formality === 'formal' && !x.archived && !x.parentId);
          const drafts = circles.filter((x) => x.formality === 'informal' && !x.archived && !x.parentId && x.youAreAdmin);
          setOrgs([{ url: WEB_INSTANCE, orgName: info.orgName || 'Organization' }]);
          setOrgSpaces({ [WEB_INSTANCE]: formal });
          setMine(formal.map((c) => ({ uuid: c.id, name: c.name, did: c.vtcDid ?? undefined })));
          setPending(drafts.map((c) => ({ circleId: c.id, name: c.name, instance: WEB_INSTANCE, orgName: info.orgName || 'Organization' })));
          setInvites([]); setPeers([]); setMyDid(null); setRequests({}); setHosted({});
          return;
        }
        const list = await spaces.list();
        setMine(list);
        setInvites(await spaces.invitations());
        setPeers(await connections.list());
        setMyDid((await profile.identity())?.did ?? null);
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
              for (const circle of circles.filter((x) => x.formality === 'formal' && !x.archived && !x.parentId)) {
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
  }, [loadOrgs, router]);
  useFocusEffect(reload);

  // Again whenever the Lobby comes back into view: what is on may have just been changed in settings.
  useFocusEffect(useCallback(() => {
    setActiveMeta((m) => (m?.url === activeUrl ? m : null));
    setUnreachable(null);
    if (!activeUrl) return;
    let live = true;
    void (async () => {
      try {
        let me: Me; let ai: boolean;
        if (IS_WEB) {
          const c = await browserClient();
          const tok = await c.accessToken();
          [me, ai] = await Promise.all([c.api.me(tok), c.api.aiStatus(tok).then((s) => s.enabled, () => false)]);
        } else {
          const { shellClient } = await import('../shell-client');
          const c = shellClient();
          const tok = await c.accessToken(activeUrl);
          [me, ai] = await Promise.all([c.client(activeUrl).me(tok), c.client(activeUrl).aiStatus(tok).then((s) => s.enabled, () => false)]);
        }
        if (live) setActiveMeta({ url: activeUrl, me, ai });
      } catch (e) {
        if (live) setUnreachable((e as Error).message);
      }
    })();
    return () => { live = false; };
  }, [activeUrl]));

  const accept = async (inv: Invitation) => {
    setBusy(true); setError(null); setMessage(null);
    try {
      await spaces.accept(inv.uuid);
      setMessage('Joined — you are now a member.');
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
      setInviteTarget(null); setInviteDid('');
      if (out?.error) setError(out.error);
      else if (out?.oobi) { setInviteOobi(out.oobi); setMessage(note); }
      else setMessage(note);
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };
  /** (1) Invite someone you hold a connection (VRC) with — direct. */
  const invitePeer = (s: Space, p: Relationship) =>
    inviteBy(s, p.remoteDid, p.remoteName ?? undefined, `Invitation issued to ${p.remoteName ?? p.remoteDid}.`);
  /** (2) Invite a person by their VTA DID — again subject to the Space's inviter rules. */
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
          ? `That was the last endorsement the Space needed, so it admitted ${row.name}.`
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
  /**
   * Found a Space **through an organization**: create the group on the instance,
   * then make it formal. The instance parents the resulting VTC to **its own VTN**,
   * so the Space is a VTC inside that organization (never an orphan community).
   */
  /** Which modules are selected for a Space about to be founded in this org. */
  const selectFor = (url: string): Set<string> => selectedModules[url] ?? new Set<string>(DEFAULT_SPACE_MODULES);
  const toggleModule = (url: string, key: string, on: boolean) => {
    setSelectedModules((m) => {
      const cur = new Set<string>(m[url] ?? DEFAULT_SPACE_MODULES);
      if (on) cur.add(key); else cur.delete(key);
      return { ...m, [url]: cur };
    });
  };

  const foundSpace = async (o: { url: string; orgName: string; vtnDid?: string | null }) => {
    const name = (newNames[o.url] ?? '').trim();
    if (!name) { setError('Give the Space a name.'); return; }
    setBusy(true); setError(null); setMessage(null);
    try {
      let token: string;
      let api: InstanceClient;
      if (IS_WEB) {
        const c = await browserClient();
        token = await c.accessToken();
        api = c.api;
      } else {
        const { shellClient } = await import('../shell-client');
        const c = shellClient();
        token = await c.accessToken(o.url);
        api = c.client(o.url);
      }
      const { circle } = await api.createCircle(token, { name, kind: 'team' });
      const unset = asking ? await setMemberChoices(asking, circle.id, picked) : [];
      setPicked({});
      // Persist the module selection made at founding.
      const selected = selectedModules[o.url] ?? new Set<string>(DEFAULT_SPACE_MODULES);
      await api.setSpaceModules(token, circle.id, SPACE_MODULES.map((m) => ({ module: m.key, enabled: selected.has(m.key) })));
      setNewNames((m) => ({ ...m, [o.url]: '' }));
      setFound(false);
      if (IS_WEB) {
        // A browser has no signing key, so formalizing finishes on the phone.
        setMessage(`Space “${name}” created. Finish founding it on your phone — use “Make formal” below — to make it a verifiable community.`);
      } else {
        await (await import('../shell-client')).shellClient().engine().formalizeGroup(o.url, circle.id);
        // Let the device learn the new community and its membership credential.
        await (await import('../shell-client')).shellClient().engine().syncCredentials(o.url).catch(() => {});
        setMessage(`Space founded — “${name}” is now in ${o.orgName}.`);
      }
      if (unset.length) setError(`What members can do could not be set for: ${unset.join(', ')}. You can set it under Rules.`);
      reload();
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };

  /** Finish founding a Space draft: make it formal (its VTC) on this phone. */
  const finishFounding = async (p: { circleId: string; name: string; instance: string }) => {
    setBusy(true); setError(null); setMessage(null);
    try {
      const { shellClient } = await import('../shell-client');
      await shellClient().engine().formalizeGroup(p.instance, p.circleId);
      await shellClient().engine().syncCredentials(p.instance).catch(() => {});
      setMessage(`“${p.name}” is now a Space — its verifiable identity is live.`);
      reload();
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };

  return (
    <TabScreen key={forgotten} active="lobby" title="Lobby">
      <ErrorText error={error} />
      {message ? <Body>{message}</Body> : null}
      {place.kind === 'org' ? <VersionNotice org={place.org.url} name={place.org.orgName} admin={activeMeta?.me.isOrgAdmin ?? false} /> : null}
      {place.kind === 'org' ? <BackupNotice org={place.org.url} name={place.org.orgName} admin={activeMeta?.me.isOrgAdmin ?? false} /> : null}

      <Button label="New Space" icon={<PlusIcon color={t.onAccent} size={18} />}
        onPress={() => { setFound((f) => !f); setError(null); }} disabled={orgs.length === 0} />
      {!IS_WEB ? <Button label="Scan a code" kind="secondary" icon={<ScanIcon color={t.accent} size={18} />} onPress={() => router.push('/add' as never)} /> : null}
      {activeUrl && activeMeta?.ai ? <Button label="Ask the assistant" kind="link" icon={<SparkIcon color={t.accent} size={18} />} onPress={() => router.push(`/org/${orgParam(activeUrl)}/assistant` as never)} /> : null}
      {orgs.length === 0 ? (
        <>
          <Body muted>A Space lives in an organization. Join or start one first.</Body>
          <Button label="Find an organization" kind="secondary" onPress={() => router.push('/find-organization' as never)} />
        </>
      ) : null}
      {found ? (
        <Card>
          {orgs.filter((o) => o.url === activeUrl).map((o) => (
            <View key={o.url} style={{ marginTop: 10 }}>
              <Field
                label={`Name of the new Space in ${o.orgName}`}
                value={newNames[o.url] ?? ''}
                onChangeText={(v) => setNewNames((m) => ({ ...m, [o.url]: v }))}
              />
              {asking ? <MemberChoices session={asking} parentId={null} aboveName={o.orgName} picked={picked} onPick={setPicked} /> : null}
              <Fold title="What it offers" preview={<Body muted style={{ marginBottom: 0 }}>Everything is on. An admin can change it later.</Body>}>
              <Body muted>Uncheck what this Space doesn’t need.</Body>
              <View style={{ marginBottom: 6 }}>
                {SPACE_MODULES.map((m) => (
                  <ModuleRow key={m.key} label={m.label} description={m.description}
                    checked={selectFor(o.url).has(m.key)} onChange={(v) => toggleModule(o.url, m.key, v)} />
                ))}
              </View>
              </Fold>
              <Button
                label="Create Space"
                onPress={() => foundSpace(o)}
                busy={busy}
                disabled={!(newNames[o.url] ?? '').trim()}
              />
            </View>
          ))}
        </Card>
      ) : null}

      {invites.length ? <SectionTitle>Invitations to you</SectionTitle> : null}
      {invites.map((inv) => (
        <Card key={inv.uuid}>
          <Text style={{ color: t.fg, fontSize: 16, fontWeight: '600' }}>{inv.communityName ?? 'A Space'}</Text>
          <Body muted>Accepting joins you to this Space.</Body>
          <Actions>
            <Button label="Accept" kind="secondary" onPress={() => accept(inv)} busy={busy} />
            <Button label="Decline" kind="ghost" onPress={() => decline(inv)} />
          </Actions>
        </Card>
      ))}

      {visiblePending.length ? (
        <>
          <SectionTitle>Spaces to finish founding</SectionTitle>
          {visiblePending.map((p) => (
            <Card key={`draft-${p.instance}-${p.circleId}`}>
              <Text style={{ color: t.fg, fontWeight: '600' }}>{p.name}</Text>
              <Text style={{ color: t.muted, fontSize: 14 }}>{p.orgName} · ready to claim</Text>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12, marginTop: 8 }}>
                {IS_WEB
                  ? <Body muted>Claim this Space from your phone.</Body>
                  : <Button label="Claim Space" kind="secondary" onPress={() => finishFounding(p)} busy={busy} />}
              </View>
            </Card>
          ))}
        </>
      ) : null}

      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
        <SectionTitle>Your Spaces</SectionTitle>
        <IconButton label="About Spaces" bordered={false} icon={<InfoIcon color={t.accent} size={20} />} onPress={() => setShowOrgs((v) => !v)} />
      </View>
      {showOrgs ? (
        <Card>
          <Body muted style={{ fontSize: 14, marginBottom: 8 }}>
            A Space is a group with its own rules, and it belongs to an organization: created through that organization,
            it lives there. A member invites people — someone they know personally, or someone known by name or address —
            and a Space open to join requests decides those by its own rules. Accepting an invitation makes you a member.
            Below are the organizations this device is signed into, with the Spaces each holds.
          </Body>
          {orgs.map((o) => (
            <View key={o.url} style={{ marginTop: 8 }}>
              <Text style={{ color: t.fg }}>{o.orgName}</Text>
              {(orgSpaces[o.url] ?? []).filter((c) => !twins.matched.has(c.id)).map((c) => (
                <Text key={c.id} style={{ color: t.muted, fontSize: 14 }}>· {c.name}</Text>
              ))}
            </View>
          ))}
        </Card>
      ) : null}
      {visibleMine.length === 0 && visibleServerSpaces.length === 0 ? <EmptyState title="No Spaces yet" hint="Create one, or scan an invitation." /> : null}
      {visibleMine.map((s) => (IS_WEB ? (
        <Row key={s.uuid} icon={<GroupsIcon color={t.accent} size={20} />} title={s.name}
          onPress={() => router.push(`/org/${orgParam(WEB_INSTANCE)}/group/${encodeURIComponent(twins.circleOfSpace[s.uuid]?.circleId ?? s.uuid)}` as never)} />
      ) : (
        <Card key={s.uuid}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
            <Pressable
              onPress={() => {
                const twin = twins.circleOfSpace[s.uuid];
                router.push(
                  (twin
                    ? `/space/${s.uuid}?org=${orgParam(twin.instance)}&circle=${encodeURIComponent(twin.circleId)}`
                    : `/space/${s.uuid}`) as never,
                );
              }}
              accessibilityRole="button"
              accessibilityLabel={`Open ${s.name}`}
              style={({ pressed }) => ({ flex: 1, minHeight: 44, justifyContent: 'center', opacity: pressed ? 0.6 : 1 })}
            >
              <CardTitle>{s.name}</CardTitle>
              {s.myRole ?? s.role ? <Text style={{ color: t.muted, fontSize: 14 }}>{s.myRole ?? s.role}</Text> : null}
            </Pressable>
            <Button label="Invite" kind="link" onPress={() => { setInviteTarget(s); setInviteOobi(null); setError(null); }} />
          </View>
          {inviteTarget?.uuid === s.uuid ? (
            <View style={{ marginTop: 8 }}>
              <Body muted>Inviting someone you already know personally is strongest; an invite by address follows the Space's inviter rules.</Body>
              <Body muted>People you are connected to:</Body>
              {peers.length === 0
                ? <Body muted>None yet — connect with someone first (Connections).</Body>
                : peers.map((p) => (
                  <Button key={p.remoteDid} label={p.remoteName ?? p.remoteDid.slice(0, 28)} kind="secondary" onPress={() => invitePeer(s, p)} busy={busy} />
                ))}
              <Field label="…or by identity address" value={inviteDid} onChangeText={setInviteDid} autoCapitalize="none" autoCorrect={false} placeholder="did:…" />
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
                  <Text style={{ color: t.muted, fontSize: 14 }}>
                    {r.count} endorsement(s){r.threshold ? ` of ${r.threshold}` : ''}{r.message ? ` · “${r.message}”` : ''}
                  </Text>
                  <Actions>
                    <Button label="Endorse" kind="secondary" onPress={() => endorseJoin(s, r)} busy={busy} />
                    <Button label="Decline" kind="ghost" onPress={() => declineJoin(s, r)} />
                  </Actions>
                </View>
              ))}
            </View>
          ) : null}
        </Card>
      )))}
      {visibleServerSpaces.map((s) => (
        <Row key={`org-${s.circleId}`} icon={<GroupsIcon color={t.accent} size={20} />} title={s.name}
          onPress={() => router.push(`/org/${orgParam(s.instance)}/group/${encodeURIComponent(s.circleId)}` as never)} />
      ))}
      {inviteOobi ? (
        <Card>
          <Body muted>Send this to them — this is the invitation they redeem:</Body>
          <Text selectable style={{ color: t.fg, fontSize: 14 }}>{inviteOobi}</Text>
        </Card>
      ) : null}

      {activeUrl && activeMeta ? <OrgTiles me={activeMeta.me} instance={activeUrl} groups={['Organization']} /> : null}
      {activeUrl && isFormer(unreachable) ? (
        <FormerOrg url={activeUrl} name={orgs.find((o) => o.url === activeUrl)?.orgName ?? 'this organization'}
          onForgotten={() => { setForgotten((n) => n + 1); setUnreachable(null); setActiveMeta(null); if (currentOrg.get() === PERSONAL_PLACE) router.replace('/personal' as never); else void loadOrgs(); }} />
      ) : activeUrl && unreachable ? (
        <Body muted>Could not reach {orgs.find((o) => o.url === activeUrl)?.orgName ?? 'this organization'}, so what it offers is not shown: {unreachable}</Body>
      ) : null}

      {activeUrl && activeMeta ? <OrgTiles me={activeMeta.me} instance={activeUrl} groups={['Governance', 'Admin']} /> : null}

    </TabScreen>
  );
}
