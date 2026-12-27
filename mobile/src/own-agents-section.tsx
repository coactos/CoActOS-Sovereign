/** The person's own AI agents, in the Personal Space. */
import { useCallback, useState } from 'react';
import { useFocusEffect, useRouter } from 'expo-router';
import { SparkIcon } from './icons';
import { lookAround, type OrgAgents } from './own-agent';
import { ownAgentStore, type OwnAgent } from './personal-space';
import { Body, Button, ErrorText, Row, SectionTitle, useTheme } from './ui';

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
  return (
    <>
      <SectionTitle>Your AI agents</SectionTitle>
      <Body muted>An agent you run with your own AI tool, such as Claude or ChatGPT. It has one identity, as you do, and you can bring it into any organization of yours that allows it. No organization is told where else it works. Agents an organization hires belong to that organization and are not shown here.</Body>
      <ErrorText error={error} />
      {mine?.map((a) => <Row key={a.did} icon={<SparkIcon color={t.accent} size={20} />} title={a.name} subtitle={where(a)} onPress={() => router.push(`/my-agent/${encodeURIComponent(a.did)}` as never)} />)}
      <Button label={mine?.length ? 'Add another agent' : 'Add your AI agent'} kind={mine?.length ? 'secondary' : 'primary'} onPress={() => router.push('/my-agent/new' as never)} />
    </>
  );
}
