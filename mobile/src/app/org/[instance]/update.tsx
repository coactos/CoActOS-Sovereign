/** Organization admins: what an update of their server brings, the button for it, and how it goes. */
import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import type { ServerUpdate } from '@coactos/client-core';
import { useOrg } from '../../../org-context';
import { IS_WEB } from '../../../session';
import { isAway, placeOf, updateSteps, whileAway } from '../../../update-words';
import { serverUpdated } from '../../../version-notice';
import { CheckIcon } from '../../../icons';
import { Actions, Badge, Body, Button, Card, CardTitle, ErrorText, ModuleRow, Note, Screen, SectionTitle, useTheme } from '../../../ui';

const EVERY_MS = 3000;

export default function UpdateServer() {
  const t = useTheme();
  const router = useRouter();
  const { session, me } = useOrg();
  const name = me?.org.name ?? 'This organization';
  const [seen, setSeen] = useState<ServerUpdate | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [tooOld, setTooOld] = useState(false);
  /** An update was seen under way here, so its end is news. */
  const [watched, setWatched] = useState(false);
  const running = seen?.job?.state === 'running';
  const wasRunning = useRef(false);

  const look = useCallback(async () => {
    if (!session) return;
    try {
      const now = await session.api.serverUpdate(await session.token());
      if (wasRunning.current && now.job?.state !== 'running') serverUpdated(session.instance);
      wasRunning.current = now.job?.state === 'running';
      if (wasRunning.current) setWatched(true);
      setSeen(now); setError(null);
    } catch (e) {
      // It is away for a while during its update.
      if (wasRunning.current && isAway(e)) setSeen((s) => (s ? whileAway(s) : s));
      else if ((e as { status?: number }).status === 404) { setTooOld(true); setError(null); } // from before 1.0.12
      else setError((e as Error).message);
    }
  }, [session]);

  useEffect(() => { void look(); }, [look]);
  useEffect(() => {
    if (!running) return undefined;
    let here = true;
    let timer: ReturnType<typeof setTimeout>;
    const again = () => { timer = setTimeout(() => void look().finally(() => { if (here) again(); }), EVERY_MS); };
    again();
    return () => { here = false; clearTimeout(timer); };
  }, [running, look]);

  const start = async () => {
    if (!session || !seen?.newest) return;
    setBusy(true); setError(null);
    try {
      const now = await session.api.startServerUpdate(await session.token(), seen.newest);
      wasRunning.current = now.job?.state === 'running';
      setWatched(true); setSeen(now);
    } catch (e) { const why = (e as Error).message; await look(); setError(why); } finally { setBusy(false); }
  };

  const set = async (change: { nightly?: boolean; timeZone?: string }) => {
    if (!session) return;
    setError(null);
    try { setSeen(await session.api.setNightlyUpdates(await session.token(), change)); serverUpdated(session.instance); } catch (e) { setError((e as Error).message); }
  };
  const here = Intl.DateTimeFormat().resolvedOptions().timeZone;

  const job = seen?.job ?? null;
  return (
    <Screen title="Server update" onBack={() => router.back()}>
      <ErrorText error={error} />
      {!seen && !error && !tooOld ? <ActivityIndicator /> : null}
      {!seen && tooOld ? <Card><CardTitle>Not from here yet</CardTitle><Note>{`${name}’s server is too old to be updated from the app. Whoever hosts it has to update it once. After that, the button is here.`}</Note></Card> : null}
      {seen && running && job ? (
        <Card>
          <CardTitle>{`Updating to version ${job.to}`}</CardTitle>
          <Note>{job.step === 'waiting' ? 'Another server is being updated first. This one goes on working until its turn.' : `${name} is away for a minute or two. You can close this page: the update goes on by itself.`}</Note>
          <View style={{ marginTop: 12, gap: 10 }} accessibilityLiveRegion="polite">
            {updateSteps(job).map((s) => (
              <View key={s.label} style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                <View style={{ width: 20, alignItems: 'center' }}>{s.state === 'done' ? <CheckIcon color={t.accent} size={18} /> : s.state === 'now' ? <ActivityIndicator size="small" color={t.accent} /> : null}</View>
                <Text style={{ color: s.state === 'later' ? t.muted : t.fg, fontSize: 16, flex: 1 }}>{s.label}</Text>
              </View>
            ))}
          </View>
        </Card>
      ) : null}
      {seen && !running && job?.state === 'done' && watched ? (
        <Card>
          <CardTitle>{`${name} is now on version ${seen.version}`}</CardTitle>
          <Note>Everything is where it was.</Note>
          {IS_WEB ? <Actions><Button label="Open the new version" onPress={() => window.location.reload()} /></Actions> : null}
        </Card>
      ) : null}
      {seen && !running && job?.state === 'failed' && seen.newest ? <Card><CardTitle>The last update did not work</CardTitle><Body muted>{job.error ?? 'Try again later.'}</Body></Card> : null}
      {seen && !running && seen.hosted && seen.newest ? (
        <>
          <Card>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <CardTitle>{`Version ${seen.newest} is out`}</CardTitle>
              {seen.security ? <Badge label="Security" tone="danger" /> : null}
            </View>
            {seen.security ? <Body>This update closes a security problem. Install it as soon as you can.</Body> : null}
            <Note>{`${name} is on version ${seen.version}. The update takes a minute or two, and nobody can use the organization during that time. A copy is made first. If the new version does not start, everything is put back as it was.`}</Note>
            <Actions><Button label={`Update to ${seen.newest}`} busy={busy} onPress={() => void start()} /></Actions>
          </Card>
          {seen.releases.length ? <SectionTitle>What is new</SectionTitle> : null}
          {seen.releases.map((r) => (
            <Card key={r.version}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}><CardTitle>{r.version}</CardTitle>{r.security ? <Badge label="Security" tone="danger" /> : null}</View>
              {r.notes.map((n) => <Body key={n}>{`• ${n}`}</Body>)}
            </Card>
          ))}
        </>
      ) : null}
      {seen && !running && !seen.newest && !(job?.state === 'done' && watched) ? (
        <Card>
          <CardTitle>{seen.hosted ? 'Nothing to update' : `Version ${seen.version}`}</CardTitle>
          <Note>{seen.hosted ? `${name} is on the newest version, ${seen.version}.` : `This server can’t be updated from here. Whoever looks after the computer it runs on can do it there.`}</Note>
        </Card>
      ) : null}
      {seen && !running && seen.nightly ? (
        <Card>
          <ModuleRow label="Update by itself at night" checked={seen.nightly.on}
            description={`Between 2 and 5 in the morning, ${placeOf(seen.nightly.timeZone)} time. A copy is made first, and put back if the new version does not start.`}
            onChange={(nightly) => void set(nightly ? { nightly, timeZone: here } : { nightly })} />
          <Note>Security updates install themselves at night even when this is off.</Note>
          {here && here !== seen.nightly.timeZone ? <Button label={`Use ${placeOf(here)} time`} kind="link" onPress={() => void set({ timeZone: here })} /> : null}
        </Card>
      ) : null}
    </Screen>
  );
}
