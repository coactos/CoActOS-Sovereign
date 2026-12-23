/**
 * A Space (P8): the container everything else lives in (D-11/D-18).
 *
 * A Space is a VTC. When a CoActOS organization hosts it, the Space is a **formal
 * circle** there and its `vtc_did` is the community's DID — so the Space's
 * **workspace** is that circle's scope on the instance (`?circleId=`). When the
 * device also knows the community on the stack, the roster and governance come from
 * the stack; the two views are the same Space, matched by DID.
 */
import { useCallback, type ReactNode, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import type { CircleDetail, CommunityPolicy, Petition, SpaceListing } from '@coactos/client-core';
import { SPACE_MODULES, type SpaceModule } from '@coactos/client-core';
import { Body, Button, Card, ErrorText, Field, ModuleRow, Row, Screen, SectionTitle, shortDid, useTheme } from '../../ui';
import { AgreementsIcon, AssetsIcon, ChatIcon, DecisionsIcon, DocumentIcon, GroupsIcon, LinkIcon, LobbyIcon, MeetingsIcon, MembersIcon, MetricsIcon, PurposeIcon, RolesIcon, RulesIcon, SkillsIcon, TensionsIcon, VotesIcon } from '../../icons';
import { spaces, type GovernanceProposal, type Space, type SpaceDetail } from '../../spaces';
import { inDeviceShell } from '../../device-bridge';
import { orgParam } from '../../session';

/** A workspace section: label, instance path, its own Space scope, and its icon. */
type Icon = (props: { color: string; size?: number }) => ReactNode;
type Section = { label: string; path: string; scoped: boolean; icon: Icon };

const SECTIONS: Record<'Productivity' | 'Governance', Section[]> = {
  Productivity: [
    { label: 'Members', path: 'members', scoped: false, icon: MembersIcon },
    { label: 'Skills', path: 'skills', scoped: true, icon: SkillsIcon },
    { label: 'Teams & projects', path: 'groups', scoped: true, icon: GroupsIcon },
    { label: 'Chat', path: 'chats', scoped: false, icon: ChatIcon },
    { label: 'Meetings', path: 'meetings', scoped: true, icon: MeetingsIcon },
    { label: 'Quick votes', path: 'votes', scoped: true, icon: VotesIcon },
    { label: 'Metrics', path: 'metrics', scoped: true, icon: MetricsIcon },
    { label: 'Assets', path: 'assets', scoped: true, icon: AssetsIcon },
    { label: 'Documents', path: 'documents', scoped: true, icon: DocumentIcon },
  ],
  Governance: [
    { label: 'Purpose', path: 'purpose', scoped: false, icon: PurposeIcon },
    { label: 'Tensions', path: 'tensions', scoped: true, icon: TensionsIcon },
    { label: 'Roles', path: 'roles', scoped: true, icon: RolesIcon },
    { label: 'Decisions', path: 'decisions', scoped: true, icon: DecisionsIcon },
    { label: 'Agreements', path: 'agreements', scoped: true, icon: AgreementsIcon },
    { label: 'Rules', path: 'rules', scoped: true, icon: RulesIcon },
  ],
};

export default function SpaceScreen() {
  const t = useTheme();
  const router = useRouter();
  const { uuid, org, circle } = useLocalSearchParams<{ uuid: string; org?: string; circle?: string }>();
  const [space, setSpace] = useState<Space | null>(null);
  const [stackDetail, setStackDetail] = useState<SpaceDetail | null>(null);
  const [circleDetail, setCircleDetail] = useState<CircleDetail | null>(null);
  const [policy, setPolicy] = useState<CommunityPolicy | null>(null);
  const [claimType, setClaimType] = useState('');
  // The directory side of this Space (P10): its listing, the petitions, and what I may do about them.
  const [listing, setListing] = useState<SpaceListing | null>(null);
  const [access, setAccess] = useState<{ member: boolean; admin: boolean } | null>(null);
  const [open, setOpen] = useState<Petition[]>([]);
  const [title, setTitle] = useState('');
  const [purpose, setPurpose] = useState('');
  const [joinMessage, setJoinMessage] = useState('');
  const [note, setNote] = useState<string | null>(null);
  const [proposals, setProposals] = useState<GovernanceProposal[]>([]);
  // Which modules are on for this Space (null = unknown/device-only → show everything).
  const [modules, setModules] = useState<Set<SpaceModule> | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(() => {
    void (async () => {
      try {
        setModules(null);
        const found = (await spaces.list()).find((s) => s.uuid === uuid) ?? null;
        setSpace(found);
        if (found?.did) {
          setStackDetail(await spaces.detail(found.did));
          const all = await spaces.proposals();
          setProposals(all.filter((p) => p.communityDid === found.did || p.communityUuid === uuid));
        } else {
          setProposals([]);
        }
        if (circle && org && inDeviceShell()) {
          const { shellClient } = await import('../../shell-client');
          const c = shellClient();
          const token = await c.accessToken(org);
          const detail = await c.client(org).circle(token, circle);
          setCircleDetail(detail);
          setPolicy(null);
          // Its rules and modules are for its members; its listing and petitions below are not.
          if (detail.circle.canAccess && detail.circle.vtcDid) setPolicy(await c.client(org).communityPolicy(token, detail.circle.vtcDid));
          // The directory half: the listing anyone can read, and the petitions I may act on.
          const api = c.client(org);
          setListing(await api.spaceListing(circle).catch(() => null));
          const view = await api.spacePetitions(token, circle);
          setAccess({ member: view.youAreAMember, admin: view.youAreAnAdmin });
          setOpen(view.petitions.filter((p) => p.status === 'pending'));
          if (detail.circle.canAccess) try {
            const mods = await api.spaceModules(token, circle);
            setModules(new Set(mods.modules.filter((m) => m.enabled).map((m) => m.module)));
          } catch { setModules(null); }
        }
      } catch (e) { setError((e as Error).message); }
    })();
  }, [uuid, org, circle]);
  useFocusEffect(reload);

  const name = circleDetail?.circle.name ?? space?.name ?? 'Space';
  const did = circleDetail?.circle.vtcDid ?? space?.did ?? null;
  const base = org ? `/org/${orgParam(org)}` : null;
  const host = (() => { if (!org) return ''; try { return new URL(org).host; } catch { return org; } })();
  const communityDid = circleDetail?.circle.vtcDid ?? space?.did ?? null;

  /** Apply a params-driven rule to this Space: permit a credential claim type. */
  const applyClaimType = async () => {
    if (!org || !communityDid) return;
    const type = claimType.trim();
    if (!type) return;
    setBusy(true); setError(null);
    try {
      const { shellClient } = await import('../../shell-client');
      const c = shellClient();
      const token = await c.accessToken(org);
      setPolicy(await c.client(org).setPolicyBinding(token, {
        did: communityDid,
        ruleType: `task:p2pts:rule:claim-type-allow:0.1#${type}`,
        params: { claim_type: type },
        circleId: circle ?? null,
      }));
      setClaimType('');
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };

  /** Co-sign a pending change to this Space's rules (its governance, D-16). */
  const coSign = async (p: GovernanceProposal) => {
    setBusy(true); setError(null);
    try {
      const out = await spaces.approveProposal(p.proposalId);
      setNote(out?.success ? 'Recorded your co-signature on the rule change.' : (out?.error ?? 'Could not co-sign.'));
      reload();
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };

  /** Turn one module on or off — an admin act, recorded on the Space's server. */
  const saveModule = async (key: SpaceModule, enabled: boolean) => {
    const before = modules === null ? new Set(SPACE_MODULES.map((m) => m.key)) : new Set(modules);
    setModules((prev) => {
      const next = new Set(prev ?? new Set(SPACE_MODULES.map((m) => m.key)));
      if (enabled) next.add(key); else next.delete(key);
      return next;
    });
    setBusy(true); setError(null);
    try {
      const h = await spaceHost();
      if (!h) { setError('This Space is not hosted by an organization this device is signed in to.'); reload(); return; }
      const token = await h.c.accessToken(h.org);
      const out = await h.c.client(h.org).setSpaceModules(token, h.circle, [{ module: key, enabled }]);
      setModules(new Set(out.modules.filter((m) => m.enabled).map((m) => m.module)));
    } catch (e) { setError((e as Error).message); setModules(before); }
    finally { setBusy(false); }
  };

  // ── the directory side (P10): what this Space publishes, and who may act on it ──

  type Shell = import('../../shell-client').ShellClient;

  /** The Space's own server, when this device is signed in to the organization hosting it. */
  const spaceHost = async (): Promise<{ c: Shell; org: string; circle: string } | null> => {
    if (!org || !circle || !inDeviceShell()) return null;
    const { shellClient } = await import('../../shell-client');
    return { c: shellClient(), org, circle };
  };

  /** Run one directory action on that server, then reload what it changed. */
  const act = async (fn: (h: { c: Shell; org: string; circle: string }) => Promise<string | void>) => {
    setBusy(true); setError(null); setNote(null);
    try {
      const h = await spaceHost();
      if (!h) { setError('This Space is not hosted by an organization this device is signed in to.'); return; }
      const said = await fn(h);
      if (said) setNote(said);
      reload();
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };

  /** Publish the listing. An admin act, signed on this device — the Space signs the listing itself. */
  const publish = () => act(async ({ c, org: o, circle: id }) => {
    setListing(await c.engine().listSpace(o, id, {
      ...(title.trim() ? { title: title.trim() } : {}),
      ...(purpose.trim() ? { purpose: purpose.trim() } : {}),
    }));
    return `Listed at ${o.replace(/\/+$/, '')}/s/${id}. Anyone can check it: the Space signed the listing itself.`;
  });

  const withdrawListing = () => act(async ({ c, org: o, circle: id }) => {
    await c.engine().unlistSpace(o, id);
    setListing(null);
    return 'The listing is withdrawn — this Space is no longer discoverable.';
  });

  const askToJoin = () => act(async ({ c, org: o, circle: id }) => {
    await c.engine().petitionToJoin(o, id, joinMessage.trim() || undefined);
    setJoinMessage('');
    return 'Your petition is with the Space. Its members decide; enough endorsements admit you.';
  });

  const withdrawPetition = (p: Petition) => act(async ({ c, org: o }) => {
    await c.engine().withdrawPetition(o, p.id);
    return 'Petition withdrawn.';
  });

  const endorsePetition = (p: Petition) => act(async ({ c, org: o }) => {
    const out = await c.engine().endorsePetition(o, p.id);
    return out.admitted
      ? `That was the last endorsement this Space needed, so it admitted ${p.requesterName || 'the petitioner'}.`
      : `${out.endorsements.length} of ${out.threshold} endorsements so far.`;
  });

  const declinePetition = (p: Petition) => act(async ({ c, org: o }) => {
    await c.engine().declinePetition(o, p.id);
    return 'Petition declined.';
  });

  /** When I am not in the Space, the only petition I can see is my own. */
  const myPetition = access && !access.member ? (open[0] ?? null) : null;

  return (
    <Screen title={name} onBack={() => router.back()}>
      <ErrorText error={error} />
      {note ? <Body>{note}</Body> : null}

      <Card>
        <Text style={{ color: t.fg, fontSize: 18, fontWeight: '600' }}>{name}</Text>
        {space?.myRole ?? space?.role ? <Text style={{ color: t.muted, fontSize: 13 }}>{space.myRole ?? space.role}</Text> : null}
        {did ? <Text selectable style={{ color: t.muted, fontSize: 11, marginTop: 4 }}>{shortDid(did)}</Text> : null}
        {circleDetail ? <Text style={{ color: t.muted, fontSize: 12, marginTop: 4 }}>Hosted by {host}</Text> : null}
      </Card>

      <SectionTitle>Workspace</SectionTitle>
      {circleDetail && !circleDetail.circle.canAccess ? (
        <Body muted>You are not a member of this Space, so its workspace is not shown here. If it takes petitions, you can ask to join below.</Body>
      ) : base ? (
        <>
          <Body muted>
            Everything a Space does lives here, on {host}. The sections a Space owns open on the Space's own scope.
          </Body>
          {(Object.keys(SECTIONS) as Array<'Productivity' | 'Governance'>).map((group) => (
            <View key={group} style={{ marginTop: 12 }}>
              <SectionTitle>{group}</SectionTitle>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
                {SECTIONS[group]
                  .filter((sec) => sec.path === 'rules' || modules === null || modules.has(sec.path as SpaceModule))
                  .map(({ label, path, scoped, icon: Icon }) => (
                    <Pressable
                      key={path}
                      accessibilityRole="button"
                      accessibilityLabel={label}
                      onPress={() => router.push((base + '/' + path + (scoped && circle ? `?circleId=${encodeURIComponent(circle)}` : '')) as never)}
                      style={({ pressed }) => ({ width: 116, alignItems: 'center', paddingVertical: 16, paddingHorizontal: 8, borderWidth: 1, borderColor: t.border, borderRadius: 12, backgroundColor: t.card, opacity: pressed ? 0.7 : 1 })}
                    >
                      <Icon color={t.accent} size={22} />
                      <Text style={{ color: t.fg, fontSize: 13, fontWeight: '600', marginTop: 8, textAlign: 'center' }}>{label}</Text>
                    </Pressable>
                  ))}
              </View>
            </View>
          ))}
          {circle ? (
            <Button
              label="This Space on the server"
              icon={<LinkIcon color={t.accent} size={16} />}
              kind="link"
              onPress={() => router.push(`${base}/group/${encodeURIComponent(circle)}` as never)}
            />
          ) : null}
        </>
      ) : (
        <Body muted>
          This Space is not hosted by an organization this device is signed in to, so its workspace cannot open here
          yet. Set up or join the organization that runs it.
        </Body>
      )}

      {stackDetail?.governance ? (
        <>
          <SectionTitle>Governance</SectionTitle>
          <Card>
            <Body muted>
              Decisions by {stackDetail.governance.adminThresholdM ?? '?'} of {stackDetail.governance.adminThresholdN ?? '?'} admins
              {stackDetail.governance.parentCommunityUuid ? ', inside a parent organization' : ''}.
            </Body>
          </Card>
        </>
      ) : null}

      <SectionTitle>Rule changes</SectionTitle>
      {proposals.length === 0 ? (
        <Body muted>No changes to this Space's rules are waiting for co-signatures.</Body>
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

      {circleDetail?.members?.length ? (
        <>
          <SectionTitle>Members</SectionTitle>
          {circleDetail.members.map((m) => (
            <Card key={m.did || m.displayName}>
              <Text style={{ color: t.fg }}>{m.displayName}</Text>
              <Text style={{ color: t.muted, fontSize: 12 }}>{m.isAdmin ? 'admin' : 'member'}</Text>
            </Card>
          ))}
        </>
      ) : stackDetail?.members?.length ? (
        <>
          <SectionTitle>Members</SectionTitle>
          {stackDetail.members.map((m) => (
            <Card key={m.did ?? m.name}>
              <Text style={{ color: t.fg }}>{m.name}</Text>
              <Text style={{ color: t.muted, fontSize: 12 }}>
                {m.role}{m.status && m.status !== 'active' ? ` · ${m.status}` : ''}{m.personhoodAsserted ? ' · verifiable' : ''}
              </Text>
            </Card>
          ))}
        </>
      ) : null}

      {circleDetail?.children?.length ? (
        <>
          <SectionTitle>Inside this Space</SectionTitle>
          {circleDetail.children.map((c) => (
            <Row key={c.id} title={c.name} subtitle={`${c.kind === 'team' ? 'Team' : 'Project'} · ${c.formality === 'formal' ? 'a Space of its own' : 'informal'}`}
              onPress={() => router.push(`${base}/group/${encodeURIComponent(c.id)}` as never)} />
          ))}
        </>
      ) : null}

      {policy ? (
        <>
          <SectionTitle>Rules</SectionTitle>
          <Card>
            <Body muted>
              {policy.rules.length
                ? `${policy.rules.length} of this platform’s rules are applied here.`
                : 'None of this platform’s rules are applied here yet, so the default policy governs.'}
              {policy.claimTypes.length ? ` This Space may issue: ${policy.claimTypes.join(', ')}.` : ''}
            </Body>
            {policy.bindings.map((b) => (
              <Text key={b.ruleType} style={{ color: t.muted, fontSize: 12 }}>
                {b.ruleType}{b.enabled ? '' : ' — off'}{b.params ? ` · ${JSON.stringify(b.params)}` : ''}
              </Text>
            ))}
            <Field
              label="Permit a credential claim type (a params-driven rule)"
              value={claimType}
              onChangeText={setClaimType}
              autoCapitalize="none"
              autoCorrect={false}
              placeholder="MembershipCredential"
            />
            <Button label="Apply" kind="secondary" onPress={applyClaimType} busy={busy} disabled={!claimType.trim()} />
            <Body muted style={{ fontSize: 12 }}>
              {policy.catalog.length} rule types are defined in this instance’s catalog. A rule it does not define
              cannot be applied: the stack ignores a rule it cannot find, so this refuses rather than write a dead binding.
            </Body>
          </Card>
        </>
      ) : null}

      {access?.admin ? (
        <>
          <SectionTitle>Modules</SectionTitle>
          <Card>
            <Body muted>
              Choose which parts of this Space are available to its members. Turning one off hides its section, and who
              can do what still follows the Space's own rules.
            </Body>
            {SPACE_MODULES.map((m) => (
              <ModuleRow key={m.key} label={m.label} description={m.description}
                checked={modules === null ? true : modules.has(m.key)}
                onChange={(checked) => saveModule(m.key, checked)} />
            ))}
          </Card>
        </>
      ) : null}

      <SectionTitle>Directory &amp; joining</SectionTitle>
      {!access || !listing ? null : (
        <Card>
          <Text style={{ color: t.fg, fontWeight: '600' }}>{listing.title}</Text>
          <Body muted style={{ fontSize: 13 }}>
            {listing.join.mode === 'petition'
              ? `Open to petitions: ${listing.join.minApprovals} member${listing.join.minApprovals === 1 ? '' : 's'} of this Space must endorse one. `
              : 'Invitation only — a member of this Space has to invite you. '}
            {listing.memberCount} member{listing.memberCount === 1 ? '' : 's'} listed.
          </Body>
          <Text selectable style={{ color: t.muted, fontSize: 12 }}>{`${String(org).replace(/\/+$/, '')}/s/${circle}`}</Text>
          <Body muted style={{ fontSize: 12, marginTop: 6 }}>
            The Space signed this listing itself, so anyone can check it. The directory is an index, never an authority:
            it never decides who belongs here.
          </Body>
        </Card>
      )}
      {access && !listing ? (
        <Body muted>This Space is not in the directory, so nobody finds it by browsing — only by invitation.</Body>
      ) : null}
      {!org || !circle ? (
        <Body muted>
          This Space is not hosted by an organization this device is signed in to, so its listing and its petitions
          cannot be handled here. Inviting people still happens in the Lobby.
        </Body>
      ) : null}

      {access?.admin && listing ? (
        <Card>
          <Body muted>Update what the directory says — an admin action you sign on this device.</Body>
          <Field label="Title" value={title} onChangeText={setTitle} placeholder={name} />
          <Field label="Purpose" value={purpose} onChangeText={setPurpose} multiline placeholder="What this Space is for, in a sentence or two." />
          <Button label="Update listing" kind="secondary" onPress={publish} busy={busy} />
          <Button label="Withdraw listing" kind="link" onPress={withdrawListing} busy={busy} />
        </Card>
      ) : null}
      {access?.admin && !listing ? (
        <Card>
          <Body muted>
            List this Space so people can find it. Making it public is your act (signed here); the listing itself is
            signed by the Space, which is what makes it checkable.
          </Body>
          <Field label="Title" value={title} onChangeText={setTitle} placeholder={name} />
          <Field label="Purpose" value={purpose} onChangeText={setPurpose} multiline placeholder="What this Space is for, in a sentence or two." />
          <Button label="List this Space" onPress={publish} busy={busy} />
        </Card>
      ) : null}

      {access?.member ? (
        open.length ? (
          <>
            <Body muted>
              People asking to join. Reaching this Space's own bar admits them — you are recording the decision its
              governance already made, not making a new one.
            </Body>
            {open.map((p) => (
              <Card key={p.id}>
                <Text style={{ color: t.fg }}>{p.requesterName || shortDid(p.requesterDid)}</Text>
                <Text style={{ color: t.muted, fontSize: 12 }}>
                  {p.endorsements.length} of {p.threshold} endorsements{p.message ? ` · “${p.message}”` : ''}
                </Text>
                <View style={{ flexDirection: 'row', gap: 16, marginTop: 8 }}>
                  <Button label="Endorse" kind="secondary" onPress={() => endorsePetition(p)} busy={busy} />
                  <Button label="Decline" kind="link" onPress={() => declinePetition(p)} />
                </View>
              </Card>
            ))}
          </>
        ) : (
          <Body muted>No petitions are waiting for endorsements.</Body>
        )
      ) : null}

      {access && !access.member ? (
        myPetition ? (
          <Card>
            <Text style={{ color: t.fg }}>Your petition is with the Space</Text>
            <Text style={{ color: t.muted, fontSize: 12 }}>
              {myPetition.endorsements.length} of {myPetition.threshold} endorsements so far.
            </Text>
            <Button label="Withdraw it" kind="link" onPress={() => withdrawPetition(myPetition)} busy={busy} />
          </Card>
        ) : listing?.join.mode === 'petition' ? (
          <Card>
            <Body muted>
              Ask to join. You are admitted when enough of the Space's members endorse you — the Space decides, not the
              directory.
            </Body>
            <Field label="A line about you (optional)" value={joinMessage} onChangeText={setJoinMessage} multiline />
            <Button label="Ask to join" onPress={askToJoin} busy={busy} />
          </Card>
        ) : (
          <Body muted>This Space is invitation only, so there is no petition to file here. Ask a member for an invitation.</Body>
        )
      ) : null}

      <Button label="Invitations &amp; the Lobby" icon={<LobbyIcon color={t.accent} size={16} />} kind="link" onPress={() => router.replace('/spaces')} />
    </Screen>
  );
}
