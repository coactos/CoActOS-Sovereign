/** The person's profiles in the Personal Space: each one, and which organization gets which. */
import { useCallback, useState } from 'react';
import { useFocusEffect, useRouter } from 'expo-router';
import { profileFor } from '@coactos/client-core';
import { ProfileIcon } from './icons';
import { sameOrg } from './org-skills';
import { profileChoice } from './personal-space';
import { profile, type ProfileRow } from './profile';
import { orgParam } from './session';
import { Badge, Body, ErrorText, ListSection, SectionLabel, SectionPart, SectionRow, ShortList, useTheme } from './ui';

/** `only` leaves out the list of organizations, where the page has one already. */
export function MyProfilesSection({ orgs, only }: { orgs: Array<{ url: string; orgName: string }>; only?: boolean }) {
  const t = useTheme();
  const router = useRouter();
  const [profiles, setProfiles] = useState<ProfileRow[] | null>(null);
  const [choices, setChoices] = useState<Array<{ org: string; profileUuid: string }>>([]);
  const [error, setError] = useState<string | null>(null);
  useFocusEffect(useCallback(() => {
    Promise.all([profile.listProfiles(), profileChoice.list()]).then(([p, c]) => { setProfiles(p); setChoices(c); }, (e: Error) => setError(e.message));
  }, []));
  const given = orgs.map((o) => ({ ...o, gets: profiles ? profileFor(profiles, choices.find((c) => sameOrg(c.org, o.url))?.profileUuid ?? null)?.profile ?? null : null }));
  const used = given.filter((o) => o.gets).length;
  const summary = !profiles ? '…' : profiles.length === 0 ? 'None yet'
    : `${profiles.length}${used ? ` · used in ${used} organization${used === 1 ? '' : 's'}` : ''}`;
  return (
    <>
      <ErrorText error={error} />
      <ListSection icon={<ProfileIcon color={t.accent} size={22} />} title="Profiles" summary={summary} addLabel="Add a profile" onAdd={() => router.push('/my-profiles?start=new' as never)}
        about="How you introduce yourself. You can have several, such as one for work and one for your neighborhood. Each organization gets one of them, with only the details you share. A new organization starts with your default.">
        {profiles?.length === 0 ? <SectionPart><Body muted>You have no profile yet, so organizations only see your name.</Body></SectionPart> : null}
        <ShortList items={profiles ?? []} things="profiles" render={(p) => {
          const n = given.filter((o) => o.gets?.uuid === p.uuid).length;
          return (
            <SectionRow key={p.uuid} title={p.label} subtitle={n ? `Used in ${n} organization${n === 1 ? '' : 's'}` : 'Not used in an organization'}
              badge={p.isDefault ? <Badge label="Default" tone="accent" /> : null} onPress={() => router.push(`/my-profiles?start=${p.uuid}` as never)} />
          );
        }} />
        {!only && profiles?.length && orgs.length ? <SectionLabel>What each organization gets</SectionLabel> : null}
        {!only && profiles?.length ? (
          <ShortList items={given} things="organizations" render={(o) => (
            <SectionRow key={o.url} title={o.orgName} subtitle={o.gets ? o.gets.label : 'Nothing until you choose a profile'} onPress={() => router.push(`/org/${orgParam(o.url)}/my-profile` as never)} />
          )} />
        ) : null}
      </ListSection>
    </>
  );
}
