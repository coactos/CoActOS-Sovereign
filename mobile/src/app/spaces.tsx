/**
 * Lobby (P6/P8): the Spaces you belong to, invitations (VICs), petitions, rule
 * changes to co-sign, and founding a Space **through an organization** — the Space
 * is a VTC inside that organization's VTN.
 */
import { useCallback, useEffect, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import { DEFAULT_SPACE_MODULES, SPACE_MODULES, type CircleSummary, type InstanceClient, type Petition } from '@coactos/client-core';
import { Body, Button, Card, EmptyState, ErrorText, Field, ModuleRow, SectionTitle, shortDid, useTheme } from '../ui';
import { TabScreen } from '../tabs';
import { spaces, petitions, type Invitation, type JoinRequest, type Space } from '../spaces';
import { ChevronRightIcon, PlusIcon, ScanIcon, SparkIcon } from '../icons';
import { connections, type Relationship } from '../connections';
import { profile } from '../profile';
import { inDeviceShell } from '../device-bridge';
import { browserClient, IS_WEB, orgParam, WEB_INSTANCE } from '../session';
import { currentOrg } from '../shell-client';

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
  const [inviteTarget, setInviteTarget] = useState<Space | null>(null);
  const [inviteOobi, setInviteOobi] = useState<string | null>(null);
  const [inviteName, setInviteName] = useState('');
  const [inviteDid, setInviteDid] = useState('');
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const activeUrl = (() => {
    const cur = currentOrg.get();
    return cur && orgs.some((o) => o.url === cur) ? cur : (orgs[0]?.url ?? null);
  })();
  const [activeMeta, setActiveMeta] = useState<{ admin: boolean; ai: boolean; canInvite: boolean } | null>(null);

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
    void (async () => {
      try {
        if (IS_WEB) {
          // A linked browser has one organization: the page's instance. Its formal
          // circles are its Spaces; Connections + Personal Space arrive with P2/P3.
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
  }, [loadOrgs]);
  useFocusEffect(reload);

  useEffect(() => {
    if (!activeUrl) { setActiveMeta(null); return; }
    let live = true;
    setActiveMeta(null);
    void (async () => {
      try {
        let admin = false; let ai = false; let canInvite = false;
        if (IS_WEB) {
          const c = await browserClient();
          const tok = await c.accessToken();
          const [me, s] = await Promise.all([c.api.me(tok), c.api.aiStatus(tok)]);
          admin = me.isOrgAdmin; ai = s.enabled; canInvite = me.can['org.invite'];
        } else {
          const { shellClient } = await import('../shell-client');
          const c = shellClient();
          const tok = await c.accessToken(activeUrl);
          const [me, s] = await Promise.all([c.client(activeUrl).me(tok), c.client(activeUrl).aiStatus(tok)]);
          admin = me.isOrgAdmin; ai = s.enabled; canInvite = me.can['org.invite'];
        }
        if (live) setActiveMeta({ admin, ai, canInvite });
      } catch {
        if (live) setActiveMeta(null);
      }
    })();
    return () => { live = false; };
  }, [activeUrl]);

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
      // Persist the module selection made at founding (the rest stay off).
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
    <TabScreen active="lobby" title="Lobby">
      <ErrorText error={error} />
      {message ? <Body>{message}</Body> : null}

      <View style={{ flexDirection: 'row', gap: 10, alignItems: 'stretch' }}>
        <View style={{ flex: 1 }}>
          <Button label="New Space" icon={<PlusIcon color={t.onAccent} size={18} />}
            onPress={() => { setFound((f) => !f); setError(null); }} disabled={orgs.length === 0} />
        </View>
        {!IS_WEB ? (
          <View style={{ flex: 1 }}>
            <Button label="Scan a code" kind="secondary" icon={<ScanIcon color={t.accent} size={18} />} onPress={() => router.push('/add' as never)} />
          </View>
        ) : null}
        {activeMeta?.ai ? (
          <Pressable
            onPress={() => router.push(`/org/${orgParam(activeUrl)}/assistant` as never)}
            accessibilityRole="button"
            accessibilityLabel="Ask the AI assistant"
            style={({ pressed }) => ({ width: 48, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: t.border, borderRadius: 12, backgroundColor: t.card, opacity: pressed ? 0.6 : 1 })}
          >
            <SparkIcon color={t.accent} size={22} />
          </Pressable>
        ) : null}
      </View>
      {orgs.length === 0 ? (
        <Body muted style={{ fontSize: 12 }}>
          A Space lives in an organization, which needs a CoActOS server. Connect to one first (Profile → Connect to an
          organization) to found a Space.
        </Body>
      ) : null}
      {found ? (
        <Card>
          <Body muted>Founding a Space creates it on one of your organizations' servers.</Body>
          {orgs.filter((o) => o.url === activeUrl).map((o) => (
            <View key={o.url} style={{ marginTop: 10 }}>
              <Text style={{ color: t.fg, fontWeight: '600' }}>{o.orgName}</Text>
              <Field
                label="Space name"
                value={newNames[o.url] ?? ''}
                onChangeText={(v) => setNewNames((m) => ({ ...m, [o.url]: v }))}
              />
              <Body muted style={{ fontSize: 13, marginTop: 4 }}>
                Modules this Space starts with (others stay off until an admin turns them on):
              </Body>
              <View style={{ borderWidth: 1, borderColor: t.border, borderRadius: 12, marginTop: 8, paddingHorizontal: 14, backgroundColor: t.card }}>
                {SPACE_MODULES.map((m) => (
                  <ModuleRow key={m.key} label={m.label} description={m.description}
                    checked={selectFor(o.url).has(m.key)} onChange={(v) => toggleModule(o.url, m.key, v)} />
                ))}
              </View>
              <Button
                label={`Found in ${o.orgName}`}
                kind="secondary"
                onPress={() => foundSpace(o)}
                busy={busy}
                disabled={!(newNames[o.url] ?? '').trim()}
              />
            </View>
          ))}
        </Card>
      ) : null}

      <SectionTitle>Invitations</SectionTitle>
      {activeUrl && activeMeta?.canInvite ? (
        <Button label="Invite people" kind="secondary" onPress={() => router.push(`/org/${orgParam(activeUrl)}` as never)} />
      ) : null}
      {invites.length === 0 ? <EmptyState title="No invitations" hint="When someone invites you to a Space, it appears here." /> : null}
      {invites.map((inv) => (
        <Card key={inv.uuid}>
          <Text style={{ color: t.fg, fontSize: 16, fontWeight: '600' }}>{inv.communityName ?? 'A Space'}</Text>
          <Body muted>Accepting joins you to this Space.</Body>
          <View style={{ flexDirection: 'row', gap: 16, marginTop: 8 }}>
            <Button label="Accept" kind="secondary" onPress={() => accept(inv)} busy={busy} />
            <Button label="Decline" kind="ghost" onPress={() => decline(inv)} />
          </View>
        </Card>
      ))}

      {visiblePending.length ? (
        <>
          <SectionTitle>Spaces to finish founding</SectionTitle>
          {visiblePending.map((p) => (
            <Card key={`draft-${p.instance}-${p.circleId}`}>
              <Text style={{ color: t.fg, fontWeight: '600' }}>{p.name}</Text>
              <Text style={{ color: t.muted, fontSize: 12 }}>{p.orgName} · ready to claim</Text>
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
        <Pressable onPress={() => setShowOrgs((v) => !v)} hitSlop={12} accessibilityRole="button" accessibilityLabel="Where Spaces and their organizations come from">
          <Text style={{ color: t.accent, fontSize: 18, fontWeight: '700' }}>?</Text>
        </Pressable>
      </View>
      {showOrgs ? (
        <Card>
          <Body muted style={{ fontSize: 13, marginBottom: 8 }}>
            A Space is a group with its own rules, and it belongs to an organization: created through that organization,
            it lives there. A member invites people — someone they know personally, or someone known by name or address —
            and a Space open to join requests decides those by its own rules. Accepting an invitation makes you a member.
            Below are the organizations this device is signed into, with the Spaces each holds.
          </Body>
          {orgs.map((o) => (
            <View key={o.url} style={{ marginTop: 8 }}>
              <Text style={{ color: t.fg }}>{o.orgName}</Text>
              {(orgSpaces[o.url] ?? []).filter((c) => !twins.matched.has(c.id)).map((c) => (
                <Text key={c.id} style={{ color: t.muted, fontSize: 12 }}>· {c.name}</Text>
              ))}
            </View>
          ))}
        </Card>
      ) : null}
      <Card>
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
          <View style={{ flexShrink: 1 }}>
            <Text style={{ color: t.fg, fontSize: 16, fontWeight: '600' }}>My Personal Space</Text>
            <Text style={{ color: t.muted, fontSize: 12 }}>your own space on this device</Text>
          </View>
          <Pressable
            onPress={() => router.push('/personal')}
            accessibilityRole="button"
            accessibilityLabel="Open your Personal Space"
            hitSlop={12}
            style={({ pressed }) => ({ marginLeft: 12, padding: 8, borderRadius: 8, borderWidth: 1, borderColor: t.border, opacity: pressed ? 0.6 : 1 })}
          >
            <ChevronRightIcon color={t.accent} size={20} />
          </Pressable>
        </View>
      </Card>
      {visibleMine.length === 0 && visibleServerSpaces.length === 0 ? <EmptyState title="No Spaces yet" hint="Found a Space, scan an invitation, or accept one above." /> : null}
      {visibleMine.map((s) => (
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
              <Pressable
                onPress={() => {
                  const twin = twins.circleOfSpace[s.uuid];
                  if (IS_WEB) {
                    router.push(`/org/${orgParam(WEB_INSTANCE)}/group/${encodeURIComponent(twin?.circleId ?? s.uuid)}` as never);
                    return;
                  }
                  router.push(
                    (twin
                      ? `/space/${s.uuid}?org=${orgParam(twin.instance)}&circle=${encodeURIComponent(twin.circleId)}`
                      : `/space/${s.uuid}`) as never,
                  );
                }}
                accessibilityRole="button"
                accessibilityLabel={`Open ${s.name}`}
                hitSlop={12}
                style={({ pressed }) => ({ padding: 8, borderRadius: 8, borderWidth: 1, borderColor: t.border, opacity: pressed ? 0.6 : 1 })}
              >
                <ChevronRightIcon color={t.accent} size={20} />
              </Pressable>
              {IS_WEB ? null : <Button label="Invite" kind="secondary" onPress={() => { setInviteTarget(s); setInviteOobi(null); setError(null); }} />}
            </View>
          </View>
          {inviteTarget?.uuid === s.uuid ? (
            <View style={{ marginTop: 8 }}>
              <Body muted>Inviting someone you already know personally is strongest; a name- or address-level invite follows the Space's inviter rules.</Body>
              <Body muted>People you are connected to:</Body>
              {peers.length === 0
                ? <Body muted>None yet — connect with someone first (Connections).</Body>
                : peers.map((p) => (
                  <Button key={p.remoteDid} label={p.remoteName ?? p.remoteDid.slice(0, 28)} kind="secondary" onPress={() => invitePeer(s, p)} busy={busy} />
                ))}
              <Field label="…or by agent name" value={inviteName} onChangeText={setInviteName} autoCapitalize="none" autoCorrect={false} placeholder="ada@riverside" />
              <Button label="Invite by name" kind="secondary" onPress={() => inviteByName(s)} busy={busy} disabled={!inviteName.trim()} />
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
                  <Text style={{ color: t.muted, fontSize: 12 }}>
                    {r.count} endorsement(s){r.threshold ? ` of ${r.threshold}` : ''}{r.message ? ` · “${r.message}”` : ''}
                  </Text>
                  <View style={{ flexDirection: 'row', gap: 16, marginTop: 6 }}>
                    <Button label="Endorse" kind="secondary" onPress={() => endorseJoin(s, r)} busy={busy} />
                    <Button label="Decline" kind="ghost" onPress={() => declineJoin(s, r)} />
                  </View>
                </View>
              ))}
            </View>
          ) : null}
        </Card>
      ))}
      {visibleServerSpaces.map((s) => (
        <Card key={`org-${s.circleId}`}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
            <View style={{ flexShrink: 1 }}>
              <Text style={{ color: t.fg, fontSize: 16, fontWeight: '600' }}>{s.name}</Text>
              <Text style={{ color: t.muted, fontSize: 11 }}>hosted by {s.orgName}</Text>
            </View>
            <Pressable
              onPress={() => router.push(`/org/${orgParam(s.instance)}/group/${encodeURIComponent(s.circleId)}` as never)}
              accessibilityRole="button"
              accessibilityLabel={`Open ${s.name}`}
              hitSlop={12}
              style={({ pressed }) => ({ padding: 8, borderRadius: 8, borderWidth: 1, borderColor: t.border, opacity: pressed ? 0.6 : 1 })}
            >
              <ChevronRightIcon color={t.accent} size={20} />
            </Pressable>
          </View>
        </Card>
      ))}
      {inviteOobi ? (
        <Card>
          <Body muted>Send this to them — this is the invitation they redeem:</Body>
          <Text selectable style={{ color: t.fg, fontSize: 12 }}>{inviteOobi}</Text>
        </Card>
      ) : null}

      {activeUrl && activeMeta?.admin ? (
        <>
          <SectionTitle>Admin</SectionTitle>
          <Button label="Org Rules" kind="secondary" onPress={() => router.push(`/org/${orgParam(activeUrl)}/rules` as never)} />
          <Button label="Organization Settings" kind="secondary" onPress={() => router.push(`/org/${orgParam(activeUrl)}` as never)} />
        </>
      ) : null}

      </TabScreen>
  );
}
