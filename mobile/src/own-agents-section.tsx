/** The person's own AI agents, in the Personal Space. */
import { useCallback, useState } from 'react';
import { useFocusEffect, useRouter } from 'expo-router';
import { SparkIcon } from './icons';
import { lookAround, type OrgAgents } from './own-agent';
import { ownAgentStore, type OwnAgent } from './personal-space';
import { Body, ErrorText, ListSection, SectionPart, SectionRow, ShortList, useTheme } from './ui';

export function OwnAgentsSection({ orgs }: { orgs: Array<{ url: string; orgName: string }> }) {
  const t = useTheme();
  const router = useRouter();
  const [mine, setMine] = useState<OwnAgent[] | null>(null);
  const [there, setThere] = useState<OrgAgents[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useFocusEffect(useCallback(() => {
    ownAgentStore.list().then(setMine, (e: Error) => setError(e.message));
    lookAround(orgs).then((r) => { setMine(r.mine); setThere(r.orgs); }, (e: Error) => setError(e.message));
  }, [orgs]));
  const where = (a: OwnAgent) => {
    const names = there?.filter((o) => o.agents.some((x) => x.did === a.did)).map((o) => o.orgName);
    return !names ? a.about || undefined : names.length ? `Works in ${names.join(', ')}` : 'Not in an organization yet';
  };
  const working = there && mine ? mine.filter((a) => there.some((o) => o.agents.some((x) => x.did === a.did))).length : 0;
  const add = () => router.push('/my-agent/new' as never);
  return (
    <>
      <ErrorText error={error} />
      <ListSection icon={<SparkIcon color={t.accent} size={22} />} title="AI agents" addLabel="Add your AI agent" onAdd={add}
        summary={!mine ? '…' : mine.length === 0 ? 'None yet' : `${mine.length}${working ? ` · ${working} at work in an organization` : ''}`}
        about="An agent you run with your own AI tool, such as Claude or ChatGPT. It has one identity, as you do, and you can bring it into any organization of yours that allows it. No organization is told where else it works. Agents that an organization hires belong to that organization and are not shown here.">
        {mine?.length === 0 ? <SectionPart><Body muted>You have not added an agent of your own.</Body></SectionPart> : null}
        <ShortList items={mine ?? []} things="agents" render={(a) => <SectionRow key={a.did} title={a.name} subtitle={where(a)} onPress={() => router.push(`/my-agent/${encodeURIComponent(a.did)}` as never)} />} />
      </ListSection>
    </>
  );
}
