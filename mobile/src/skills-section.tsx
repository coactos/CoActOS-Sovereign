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
import { Body, Button, Card, Checkbox, ErrorText, Field, SectionTitle, Segmented, useTheme } from './ui';

const LEVEL_OPTIONS = SKILL_LEVELS.map((l) => [l, SKILL_LEVEL_LABELS[l]] as [SkillLevel, string]);
const BLANK = { name: '', category: '', description: '', mastery: 'learning' as SkillLevel };

function SkillForm({ initial, saveLabel, onSave, onCancel, busy }: {
  initial: typeof BLANK; saveLabel: string; onSave: (v: typeof BLANK) => Promise<boolean>; onCancel?: () => void; busy: boolean;
}) {
  const [v, setV] = useState(initial);
  return (
    <>
      <Field label="Skill" value={v.name} onChangeText={(name) => setV({ ...v, name })} placeholder="Facilitation" />
      <Field label="Category (optional)" value={v.category} onChangeText={(category) => setV({ ...v, category })} />
      <Field label="Description (optional)" value={v.description} onChangeText={(description) => setV({ ...v, description })} multiline />
      <Segmented label="Level" value={v.mastery} options={LEVEL_OPTIONS} onChange={(mastery) => setV({ ...v, mastery })} />
      <Button label={saveLabel} busy={busy} disabled={!v.name.trim()} onPress={() => void onSave(v).then((ok) => { if (ok) setV(initial); })} />
      {onCancel ? <Button label="Cancel" kind="ghost" onPress={onCancel} /> : null}
    </>
  );
}

export function SkillsSection() {
  const t = useTheme();
  const [skills, setSkills] = useState<Skill[] | null>(null);
  const [sync, setSync] = useState<SkillSyncState | null>(null);
  const [orgs, setOrgs] = useState<{ url: string; orgName: string }[]>([]);
  const [offers, setOffers] = useState<SkillOffer[]>([]);
  const [suggestions, setSuggestions] = useState<SkillSuggestion[]>([]);
  const [skip, setSkip] = useState<string[]>([]);
  const [editing, setEditing] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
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

  const change = async (fn: () => Promise<unknown>): Promise<boolean> => {
    setBusy(true); setError(null); setMessage(null);
    try {
      await fn();
      await load();
      void send().catch((e: Error) => setError(e.message));
      return true;
    } catch (e) { setError((e as Error).message); return false; } finally { setBusy(false); }
  };

  const decide = (take: string[]) => change(async () => {
    const r = await skillStore.decide(offers, take);
    setSuggestions([]); setSkip([]);
    if (take.length) setMessage(`${r.added} added, ${r.raised} raised to the level on record.`);
  });

  return (
    <>
      <SectionTitle>Your skills</SectionTitle>
      <Body muted>Your skills are yours and come with you. Every organization you join gets a copy, and all its members can see it. Untick an organization to hide a skill from it.</Body>
      <ErrorText error={error} />
      {message ? <Body muted>{message}</Body> : null}

      {suggestions.length ? (
        <Card>
          <Text style={{ color: t.fg, fontSize: 16, fontWeight: '600' }}>Skills already on record for you</Text>
          <Body muted>Your organizations have these levels for you. Some may have been set by an admin. Choose which to add to your own skills; all your organizations will then see them unless you hide them.</Body>
          {suggestions.map((s) => (
            <View key={s.key}>
              <Checkbox label={`${s.name} · ${SKILL_LEVEL_LABELS[s.mastery]}`} checked={!skip.includes(s.key)}
                onChange={(on) => setSkip(on ? skip.filter((k) => k !== s.key) : [...skip, s.key])} />
              {s.levels.length > 1
                ? <Body muted style={{ fontSize: 12 }}>Recorded as {s.levels.map((l) => SKILL_LEVEL_LABELS[l]).join(' and ')}; the highest is used.</Body> : null}
              {s.current ? <Body muted style={{ fontSize: 12 }}>You have this as {SKILL_LEVEL_LABELS[s.current]}; adding it raises your level.</Body> : null}
            </View>
          ))}
          <Button label="Add the ticked skills" busy={busy} disabled={suggestions.every((s) => skip.includes(s.key))}
            onPress={() => void decide(suggestions.map((s) => s.key).filter((k) => !skip.includes(k)))} />
          <Button label="Add none, and do not ask again" kind="ghost" onPress={() => void decide([])} />
        </Card>
      ) : null}

      {sync && sync.revision > 0 ? orgs.map((o) => {
        const { pending, error: why } = skillsPending(sync, o.url);
        return (
          <Text key={o.url} style={{ color: t.muted, fontSize: 13 }}>
            {o.orgName}: {pending ? `waiting to be updated, will try again${why ? ` (${why})` : ''}` : 'up to date'}
          </Text>
        );
      }) : null}

      {skills?.length === 0 ? <Body muted>No skills yet.</Body> : null}
      {skills?.map((s) => (
        <Card key={s.uuid}>
          {editing === s.uuid ? (
            <SkillForm initial={{ name: s.name, category: s.category, description: s.description, mastery: s.mastery }} saveLabel="Save" busy={busy}
              onSave={async (v) => { const ok = await change(() => skillStore.update(s.uuid, v)); if (ok) setEditing(null); return ok; }}
              onCancel={() => setEditing(null)} />
          ) : (
            <>
              <Text style={{ color: t.fg, fontSize: 16, fontWeight: '600' }}>{s.name} · {SKILL_LEVEL_LABELS[s.mastery]}</Text>
              {s.category ? <Text style={{ color: t.muted, fontSize: 13 }}>{s.category}</Text> : null}
              {s.description ? <Text style={{ color: t.muted, fontSize: 13 }}>{s.description}</Text> : null}
              {orgs.map((o) => {
                const visible = !s.hiddenFrom.some((h) => sameOrg(h, o.url));
                return (
                  <Checkbox key={o.url} label={`Shown to ${o.orgName}`} checked={visible}
                    onChange={(on) => void change(() => skillStore.setHidden(s.uuid, o.url, !on))} />
                );
              })}
              <View style={{ flexDirection: 'row', gap: 16, marginTop: 4 }}>
                <Button label="Edit" kind="link" onPress={() => { setRemoving(null); setEditing(s.uuid); }} />
                {removing === s.uuid ? (
                  <>
                    <Button label="Remove it everywhere" kind="link" busy={busy} onPress={() => { setRemoving(null); void change(() => skillStore.remove(s.uuid)); }} />
                    <Button label="Keep it" kind="link" onPress={() => setRemoving(null)} />
                  </>
                ) : <Button label="Remove" kind="link" onPress={() => setRemoving(s.uuid)} />}
              </View>
            </>
          )}
        </Card>
      ))}

      <SectionTitle>Add a skill</SectionTitle>
      <SkillForm initial={BLANK} saveLabel="Add skill" busy={busy} onSave={(v) => change(() => skillStore.create(v))} />
    </>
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
      {s.category ? <Text style={{ color: t.muted, fontSize: 13 }}>{s.category}</Text> : null}
      {s.description ? <Text style={{ color: t.muted, fontSize: 13 }}>{s.description}</Text> : null}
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
        <Text style={{ color: data.error ? t.danger : t.muted, fontSize: 13, marginTop: 8 }}>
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
