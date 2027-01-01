/** Skills in the Personal Space: the person's own list, and which organizations see each one. */
import { useCallback, useState } from 'react';
import { Text, View } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import { SKILL_LEVELS, SKILL_LEVEL_LABELS, type SharedSkill, type SkillLevel } from '@coactos/client-core';
import { skillStore, type Skill, type SkillOffer, type SkillSuggestion, type SkillSyncState } from './personal-space';
import { useOrg } from './org-context';
import { sameOrg, skillsInOrg, skillsPending } from './org-skills';
import { IS_WEB, knownOrgs } from './session';
import { recordedSkills, syncSkills } from './skill-sync';
import { useLoad } from './use-load';
import { SkillsIcon } from './icons';
import { Body, Button, Card, Checkbox, ErrorText, Field, ListSection, Screen, SectionPart, SectionRow, SectionTitle, Segmented, ShortList, useTheme } from './ui';

const LEVEL_OPTIONS = SKILL_LEVELS.map((l) => [l, SKILL_LEVEL_LABELS[l]] as [SkillLevel, string]);
const BLANK = { name: '', category: '', description: '', mastery: 'learning' as SkillLevel };

function SkillForm({ initial, saveLabel, onSave, busy }: {
  initial: typeof BLANK; saveLabel: string; onSave: (v: typeof BLANK) => Promise<boolean>; busy: boolean;
}) {
  const [v, setV] = useState(initial);
  return (
    <>
      <Field label="Skill" value={v.name} onChangeText={(name) => setV({ ...v, name })} placeholder="Facilitation" />
      <Field label="Category (optional)" value={v.category} onChangeText={(category) => setV({ ...v, category })} />
      <Field label="Description (optional)" value={v.description} onChangeText={(description) => setV({ ...v, description })} multiline />
      <Segmented label="Level" value={v.mastery} options={LEVEL_OPTIONS} onChange={(mastery) => setV({ ...v, mastery })} />
      <Button label={saveLabel} busy={busy} disabled={!v.name.trim()} onPress={() => void onSave(v)} />
    </>
  );
}

/** What organizations see of one skill. */
const shownTo = (s: Skill, orgs: { url: string; orgName: string }[]): string => {
  const hidden = orgs.filter((o) => s.hiddenFrom.some((h) => sameOrg(h, o.url)));
  if (!orgs.length) return s.category;
  if (!hidden.length) return orgs.length === 1 ? `Shown to ${orgs[0].orgName}` : `Shown to all ${orgs.length} organizations`;
  return hidden.length === orgs.length ? 'Only you see it' : `Hidden from ${hidden.map((o) => o.orgName).join(', ')}`;
};

export function SkillsSection() {
  const t = useTheme();
  const router = useRouter();
  const [skills, setSkills] = useState<Skill[] | null>(null);
  const [sync, setSync] = useState<SkillSyncState | null>(null);
  const [orgs, setOrgs] = useState<{ url: string; orgName: string }[]>([]);
  const [offers, setOffers] = useState<SkillOffer[]>([]);
  const [suggestions, setSuggestions] = useState<SkillSuggestion[]>([]);
  const [skip, setSkip] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const load = useCallback(async () => {
    const [list, state, joined] = await Promise.all([skillStore.list(), skillStore.syncState(), knownOrgs()]);
    setSkills(list); setSync(state); setOrgs(joined);
  }, []);
  /** Send what changed, then show which organizations have it. */
  const send = useCallback(async () => { await syncSkills(); setSync(await skillStore.syncState()); }, []);
  const ask = useCallback(async () => {
    const found = await recordedSkills();
    setOffers(found);
    setSuggestions(await skillStore.suggest(found));
  }, []);

  useFocusEffect(useCallback(() => {
    void (async () => {
      try { await load(); await Promise.all([send(), ask()]); } catch (e) { setError((e as Error).message); }
    })();
  }, [load, send, ask]));

  const decide = async (take: string[]) => {
    setBusy(true); setError(null); setMessage(null);
    try {
      const r = await skillStore.decide(offers, take);
      setSuggestions([]); setSkip([]);
      if (take.length) setMessage(`${r.added} added, ${r.raised} raised to the level on record.`);
      await load();
      void send().catch((e: Error) => setError(e.message));
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };

  const partly = skills?.filter((s) => orgs.some((o) => s.hiddenFrom.some((h) => sameOrg(h, o.url)))).length ?? 0;
  const waiting = sync && sync.revision > 0 ? orgs.filter((o) => skillsPending(sync, o.url).pending) : [];
  const summary = !skills ? '…' : [
    skills.length ? String(skills.length) : 'None yet',
    partly ? `${partly} not shown everywhere` : '',
    suggestions.length ? `${suggestions.length} to look at` : '',
  ].filter(Boolean).join(' · ');
  return (
    <>
      <ErrorText error={error} />
      <ListSection icon={<SkillsIcon color={t.accent} size={22} />} title="Skills" summary={summary} addLabel="Add a skill" onAdd={() => router.push('/my-skill/new' as never)}
        about="What you are good at, or learning. Your skills are yours and come with you: every organization you join gets a copy that all its members can see, so that people know who to ask. Open a skill to change it or to hide it from an organization.">
        {suggestions.length ? (
          <SectionPart>
            <Text style={{ color: t.fg, fontSize: 16, fontWeight: '600' }}>Skills already on record for you</Text>
            <Body muted>Your organizations have these levels for you. Some may have been set by an admin. Choose which to add to your own skills; all your organizations will then see them unless you hide them.</Body>
            {suggestions.map((s) => (
              <View key={s.key}>
                <Checkbox label={`${s.name} · ${SKILL_LEVEL_LABELS[s.mastery]}`} checked={!skip.includes(s.key)}
                  onChange={(on) => setSkip(on ? skip.filter((k) => k !== s.key) : [...skip, s.key])} />
                {s.levels.length > 1
                  ? <Body muted style={{ fontSize: 14 }}>Recorded as {s.levels.map((l) => SKILL_LEVEL_LABELS[l]).join(' and ')}; the highest is used.</Body> : null}
                {s.current ? <Body muted style={{ fontSize: 14 }}>You have this as {SKILL_LEVEL_LABELS[s.current]}; adding it raises your level.</Body> : null}
              </View>
            ))}
            <Button label="Add the ticked skills" busy={busy} disabled={suggestions.every((s) => skip.includes(s.key))}
              onPress={() => void decide(suggestions.map((s) => s.key).filter((k) => !skip.includes(k)))} />
            <Button label="Add none, and do not ask again" kind="ghost" onPress={() => void decide([])} />
          </SectionPart>
        ) : null}
        {message ? <SectionPart><Body muted>{message}</Body></SectionPart> : null}
        {waiting.length ? <SectionPart><Body muted style={{ fontSize: 14 }}>{waiting.map((o) => o.orgName).join(' and ')} {waiting.length === 1 ? 'does' : 'do'} not have your latest changes yet. They are sent again automatically.</Body></SectionPart> : null}
        {skills?.length === 0 && !suggestions.length ? <SectionPart><Body muted>You have not added a skill yet.</Body></SectionPart> : null}
        <ShortList items={skills ?? []} things="skills" render={(s) => (
          <SectionRow key={s.uuid} title={`${s.name} · ${SKILL_LEVEL_LABELS[s.mastery]}`} subtitle={shownTo(s, orgs)} onPress={() => router.push(`/my-skill/${s.uuid}` as never)} />
        )} />
      </ListSection>
    </>
  );
}

/** Adding, changing, hiding or removing one of the person's own skills. */
export function SkillPage({ id }: { id: string }) {
  const router = useRouter();
  const isNew = id === 'new';
  const [skill, setSkill] = useState<Skill | null>(null);
  const [orgs, setOrgs] = useState<{ url: string; orgName: string }[]>([]);
  const [removing, setRemoving] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    if (IS_WEB) return;
    setOrgs(await knownOrgs());
    if (isNew) return;
    const s = (await skillStore.list()).find((x) => x.uuid === id);
    if (!s) throw new Error('This skill is not on this phone.');
    setSkill(s);
  }, [id, isNew]);
  useFocusEffect(useCallback(() => { load().catch((e: Error) => setError(e.message)); }, [load]));

  const change = async (fn: () => Promise<unknown>): Promise<boolean> => {
    setBusy(true); setError(null);
    try { await fn(); void syncSkills().catch(() => { /* sent again when the Personal Space is opened */ }); return true; }
    catch (e) { setError((e as Error).message); return false; } finally { setBusy(false); }
  };
  const leave = async (fn: () => Promise<unknown>) => { const ok = await change(fn); if (ok) router.back(); return ok; };

  return (
    <Screen title={isNew ? 'Add a skill' : 'My skill'} onBack={() => router.back()}>
      <ErrorText error={error} />
      {IS_WEB ? <Body>Your skills are on your phone. Open them in the CoActOS app.</Body> : null}
      {!IS_WEB && isNew ? <SkillForm initial={BLANK} saveLabel="Add skill" busy={busy} onSave={(v) => leave(() => skillStore.create(v))} /> : null}
      {skill ? (
        <>
          <SkillForm key={skill.uuid} initial={{ name: skill.name, category: skill.category, description: skill.description, mastery: skill.mastery }} saveLabel="Save" busy={busy}
            onSave={(v) => leave(() => skillStore.update(skill.uuid, v))} />
          {orgs.length ? <SectionTitle>Who sees it</SectionTitle> : null}
          {orgs.map((o) => (
            <Checkbox key={o.url} label={`Shown to ${o.orgName}`} checked={!skill.hiddenFrom.some((h) => sameOrg(h, o.url))}
              onChange={(on) => void change(async () => { await skillStore.setHidden(skill.uuid, o.url, !on); await load(); })} />
          ))}
          <View style={{ height: 24 }} />
          {removing ? (
            <Card>
              <Body>Remove {skill.name} from this phone and from every organization?</Body>
              <Button label="Remove it everywhere" kind="danger" busy={busy} onPress={() => void leave(() => skillStore.remove(skill.uuid))} />
              <Button label="Keep it" kind="secondary" onPress={() => setRemoving(false)} />
            </Card>
          ) : <Button label="Remove this skill" kind="danger" onPress={() => setRemoving(true)} />}
        </>
      ) : null}
    </Screen>
  );
}

/** The person's own skills as one organization has them. Changed in the Personal Space, not here. */
export function OrgSkills() {
  const t = useTheme();
  const router = useRouter();
  const { me } = useOrg();
  const { data, error } = useLoad(async (s, tok) => {
    if (IS_WEB) return skillsInOrg(await s.api.mySkills(tok), s.instance, null);
    await syncSkills(s.instance);
    const [server, skills, sync] = await Promise.all([s.api.mySkills(tok), skillStore.list(), skillStore.syncState()]);
    return skillsInOrg(server, s.instance, { skills, sync });
  }, []);
  const org = me?.org.name ?? 'this organization';
  const card = (s: SharedSkill) => (
    <Card key={s.uuid}>
      <Text style={{ color: t.fg, fontSize: 16, fontWeight: '600' }}>{s.name} · {SKILL_LEVEL_LABELS[s.mastery]}</Text>
      {s.category ? <Text style={{ color: t.muted, fontSize: 14 }}>{s.category}</Text> : null}
      {s.description ? <Text style={{ color: t.muted, fontSize: 14 }}>{s.description}</Text> : null}
    </Card>
  );
  return (
    <>
      <Body muted>
        Your own skills, as {org} has them. Every member can see them.
        {IS_WEB ? ' Add, change or hide skills in your Personal Space, in the app on your phone.' : ''}
      </Body>
      <ErrorText error={error} />
      {IS_WEB ? null : <Button label="Edit in my Personal Space" kind="secondary" onPress={() => router.push('/personal?back=1' as never)} />}
      {data ? (
        <Text style={{ color: data.error ? t.danger : t.muted, fontSize: 14, marginTop: 8 }}>
          {data.pending
            ? `Your latest changes have not reached ${org} yet${data.error ? ` (${data.error})` : ''}. The app keeps trying.`
            : data.syncedAt ? `${IS_WEB ? 'Last sent from your phone' : 'Up to date. Last sent'} ${new Date(data.syncedAt).toLocaleString()}.` : 'Nothing has been sent yet.'}
        </Text>
      ) : null}
      <SectionTitle>{`Shown to ${org}`}</SectionTitle>
      {data && !data.shown.length ? <Body muted>No skills here yet.</Body> : null}
      {data?.shown.map(card)}
      {data?.hidden?.length ? (
        <>
          <SectionTitle>{`Hidden from ${org}`}</SectionTitle>
          <Body muted>Only you see these, on this phone.</Body>
          {data.hidden.map(card)}
        </>
      ) : null}
    </>
  );
}
