/**
 * Hire an AI agent: choose who (a ready-made profile, one of your own, or for a role that exists), look
 * over the role and how it works, and hire. The agent service does the rest, up to the two signatures.
 */
import { useState } from 'react';
import { Text } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { AGENT_PROFILES, type AgentProfile, type HostingLimits, type RoleSummary } from '@coactos/client-core';
import { fromForm, toForm, type HostingForm } from '../../../agent-words';
import { DraftWithAssistant, useDraft } from '../../../ai-drafts';
import { HostingFields } from '../../../hosting-fields';
import { RolesIcon, SparkIcon } from '../../../icons';
import { useOrg } from '../../../org-context';
import { RoleFields, draftOf, draftProblem, roleBody, type RoleDraft } from '../../../role-form';
import { orgParam } from '../../../session';
import { useLoad } from '../../../use-load';
import { Body, Button, Card, ErrorText, Field, Row, Screen, SectionTitle, useTheme } from '../../../ui';

const EVERYWHERE = 'The whole organization';

/** What the settings start from: the profile's, within what this organization's agents may cost. */
function startForm(p: AgentProfile | null, limits: HostingLimits): HostingForm {
  return { ...toForm(null, limits), ...(p ? { instructions: p.instructions, web: p.web, when: p.when } : {}) };
}

export default function Hire() {
  const t = useTheme();
  const router = useRouter();
  const { me } = useOrg();
  const { roleId } = useLocalSearchParams<{ roleId?: string }>();
  const { data, error: loadError, session } = useLoad(async (s, tok) => {
    const [{ hosting }, { circles }, { roles }] = await Promise.all([s.api.agents(tok), s.api.circles(tok), s.api.roles(tok)]);
    if (!hosting?.slots) throw new Error('Hiring AI agents is not switched on for this organization.');
    const runs = circles.filter((c) => c.youAreAdmin && !c.archived);
    return { hosting, roles, places: [...(me?.isOrgAdmin ? [{ id: null as string | null, name: EVERYWHERE }] : []), ...runs.map((c) => ({ id: c.id as string | null, name: c.name }))] };
  }, [me?.isOrgAdmin]);
  const [step, setStep] = useState<'who' | 'role' | 'details'>(roleId ? 'details' : 'who');
  const [profile, setProfile] = useState<AgentProfile | null>(null);
  const [into, setInto] = useState<string | null>(roleId ?? null);
  const [place, setPlace] = useState<string | null | undefined>(undefined);
  const [placing, setPlacing] = useState(false);
  const [draft, setDraft] = useState<RoleDraft>(() => draftOf());
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState('');
  const [about, setAbout] = useState('');
  const [changed, setForm] = useState<HostingForm | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useDraft('role', (o) => setDraft((d) => ({
    ...d, name: o.name || d.name, purpose: o.purpose ?? '', responsibilities: (o.responsibilities ?? []).join('\n'),
    accountabilities: (o.accountabilities ?? []).join('\n'), decisionRights: o.decisionRights ?? '',
  })));

  const back = () => {
    setError(null);
    if (step === 'who' || roleId) router.back();
    else setStep('who');
  };
  if (!data) return <Screen title="Hire an AI agent" onBack={() => router.back()}><ErrorText error={loadError} /></Screen>;
  const { hosting, places, roles } = data;
  const form = changed ?? startForm(profile, hosting);
  const existing: RoleSummary | undefined = into ? roles.find((r) => r.id === into) : undefined;
  const where = places.find((p) => p.id === place) ?? (profile?.wide ? null : places.find((p) => p.id)) ?? places[0];

  const start = (p: AgentProfile | null, role: string | null = null) => {
    setProfile(p);
    setInto(role);
    setName(p?.title ?? '');
    setAbout(p?.about ?? '');
    setDraft({ ...draftOf(), ...(p ? { ...p.role, responsibilities: p.role.responsibilities.join('\n'), accountabilities: p.role.accountabilities.join('\n') } : {}) });
    setEditing(!p);
    setForm(null);
    setStep('details');
  };

  const hire = async () => {
    if (!session) return;
    const problem = into ? null : draftProblem(draft);
    if (problem) { setError(problem); return; }
    setBusy(true);
    setError(null);
    try {
      await session.api.orderAgent(await session.token(), {
        name, about, settings: fromForm(form, hosting),
        role: into ? { roleId: into } : { circleId: where.id, ...roleBody(draft) },
      });
      router.replace(`/org/${orgParam(session.instance)}/agents` as never);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  if (step === 'who') {
    return (
      <Screen title="Hire an AI agent" onBack={back}>
        <Body muted>Choose who you need. You can change everything about it on the next page.</Body>
        {places.length ? AGENT_PROFILES.map((p) => (
          <Row key={p.key} icon={<SparkIcon color={t.accent} size={20} />} title={p.title} subtitle={p.about} onPress={() => start(p)} />
        )) : <Body>You can hire into a role in a group you run. Create a group first, or ask an organization admin.</Body>}
        <SectionTitle>Or</SectionTitle>
        {places.length ? <Row icon={<SparkIcon color={t.accent} size={20} />} title="Start from scratch" subtitle="Describe the agent and its role yourself" onPress={() => start(null)} /> : null}
        <Row icon={<RolesIcon color={t.accent} size={20} />} title="Fill a role you already have" subtitle="Hire an agent into it" onPress={() => setStep('role')} />
      </Screen>
    );
  }
  if (step === 'role') {
    const free = roles.filter((r) => !r.archived && places.some((p) => p.id === r.circleId));
    return (
      <Screen title="Which role?" onBack={back}>
        {free.length ? free.map((r) => (
          <Row key={r.id} icon={<RolesIcon color={t.accent} size={20} />} title={r.name} onPress={() => start(null, r.id)}
            subtitle={`${r.circleName ?? 'Organization-wide'} · ${r.holders.length ? `held by ${r.holders.map((h) => h.displayName).join(', ')}` : 'nobody holds it'}`} />
        )) : <Body>There are no roles yet that you can offer.</Body>}
      </Screen>
    );
  }

  if (into ? !existing : !where) return <Screen title="Hire an AI agent" onBack={back}><Body>This role is not here any more, or you cannot offer it.</Body></Screen>;
  const summary = existing ?? { name: draft.name, purpose: draft.purpose, circleName: null };
  return (
    <Screen title={profile ? `Hire a ${profile.title}` : existing ? `Hire for ${existing.name}` : 'Hire an AI agent'} onBack={back}>
      <Field label="Its name" value={name} onChangeText={setName} maxLength={80} autoFocus={!profile} />
      <Field label="What it does" hint="Members see this." value={about} onChangeText={setAbout} maxLength={500} multiline />

      <SectionTitle>Its role</SectionTitle>
      {existing ? null : (
        <>
          <Row title={where.name} subtitle="Where it works. Tap to change." onPress={() => setPlacing(!placing)} />
          {placing ? places.filter((p) => p !== where).map((p) => (
            <Row key={p.id ?? 'org'} title={p.name} onPress={() => { setPlace(p.id); setPlacing(false); }} />
          )) : null}
          <Body muted>{where.id ? 'It works with the tasks, documents, meetings and decisions of this group, and can read its finances.' : 'It works with what belongs to the whole organization, and can read its finances. It does not see inside groups, so choose a group if its work is there.'}</Body>
        </>
      )}
      {existing || !editing ? (
        <Card>
          <Text style={{ color: t.fg, fontSize: 16, fontWeight: '600' }}>{summary.name}</Text>
          {summary.purpose ? <Body muted style={{ marginTop: 4 }}>{summary.purpose}</Body> : null}
          {existing ? <Body muted style={{ marginBottom: 0 }}>{existing.circleName ?? 'Organization-wide'}</Body>
            : <Button label="See or change the role" kind="link" onPress={() => setEditing(true)} />}
        </Card>
      ) : (
        <>
          <DraftWithAssistant kind="role" context={{ circleId: where.id ?? undefined, name: draft.name, purpose: draft.purpose }} />
          <RoleFields draft={draft} onChange={(p) => setDraft((d) => ({ ...d, ...p }))} />
        </>
      )}

      <SectionTitle>How it works</SectionTitle>
      <HostingFields form={form} limits={hosting} onChange={(v) => setForm({ ...form, ...v })} />
      <Body muted>After you hire it, it takes about a minute to set up. Then you sign twice on your phone: once to answer for it, and once to give it the role. After that it starts by itself.</Body>
      <ErrorText error={error} />
      <Button label="Hire" onPress={() => void hire()} busy={busy} disabled={!name.trim() || (!into && !draft.name.trim())} />
    </Screen>
  );
}
