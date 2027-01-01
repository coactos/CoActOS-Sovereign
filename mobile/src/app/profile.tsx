/** Profile (P4): your card in the organization selected at the top, your profiles, your identity and the way to the settings. */
import { useCallback, useState } from 'react';
import { useFocusEffect, useRouter } from 'expo-router';
import { VERSION } from '@coactos/client-core';
import { MyOrgCard } from '../card-editor';
import { ProfileIcon, SettingsIcon } from '../icons';
import { OrgProvider, useOrg } from '../org-context';
import { placeFor } from '../place';
import { profile } from '../profile';
import { ProfilesSection } from '../profiles-section';
import { IS_WEB, knownOrgs, orgParam, WEB_INSTANCE } from '../session';
import { currentOrg } from '../shell-client';
import { TabScreen } from '../tabs';
import { AppearanceChoice } from '../appearance-choice';
import { Card, CardTitle, ErrorText, Identifier, Note, Row, SectionTitle, useTheme } from '../ui';

export default function Profile() {
  const t = useTheme();
  const router = useRouter();
  const [me, setMe] = useState<{ did?: string; name?: string | null } | null>(null);
  const [orgs, setOrgs] = useState<Array<{ url: string; orgName: string }>>([]);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(0);

  useFocusEffect(useCallback(() => {
    void (async () => {
      try { if (!IS_WEB) { setOrgs(await knownOrgs()); setMe(await profile.identity()); } }
      catch (e) { setError((e as Error).message); }
    })();
  }, []));

  const place = placeFor(currentOrg.get(), orgs);
  const here = IS_WEB ? WEB_INSTANCE : place.kind === 'org' ? place.org.url : null;
  const others = orgs.filter((o) => o.url !== here);
  return (
    <TabScreen active="profile" title="Profile">
      <ErrorText error={error} />
      {here ? <OrgProvider key={here} instance={here}><CardHere sent={sent} /></OrgProvider> : null}
      {others.length ? <SectionTitle>{here ? 'Your cards elsewhere' : 'Your cards'}</SectionTitle> : null}
      {others.map((o) => (
        <Row key={o.url} icon={<ProfileIcon color={t.accent} size={20} />} title={o.orgName} subtitle="Your picture, name and profile there" onPress={() => router.push(`/org/${orgParam(o.url)}/my-profile` as never)} />
      ))}

      {IS_WEB ? null : <><SectionTitle>Your profiles</SectionTitle><ProfilesSection onSent={() => setSent((n) => n + 1)} /></>}

      {me?.did ? <><SectionTitle>Your identity</SectionTitle><IdentityCard name={me.name} did={me.did} /></> : null}

      {IS_WEB ? <><SectionTitle>Settings</SectionTitle><AppearanceChoice /></> : (
        <Row icon={<SettingsIcon color={t.accent} size={20} />} title="Settings" subtitle="Backup, your 24 words, unlocking, deleting your identity" onPress={() => router.push('/settings' as never)} />
      )}
      <Note>{IS_WEB ? '' : 'Your keys stay on this device, never on a server. '}CoActOS {VERSION}</Note>
    </TabScreen>
  );
}

function CardHere({ sent }: { sent: number }) {
  const { me, name } = useOrg();
  return (
    <>
      {name ? <SectionTitle>{`Your card in ${name}`}</SectionTitle> : null}
      <MyOrgCard folded sent={sent} />
      {IS_WEB && me ? <><SectionTitle>Your identity</SectionTitle><IdentityCard name={me.displayName} did={me.did} /></> : null}
    </>
  );
}

function IdentityCard({ name, did }: { name?: string | null; did: string }) {
  return (
    <Card>
      <CardTitle>{name || 'Your identity'}</CardTitle>
      <Note>It proves that what you sign is really yours.</Note>
      <Identifier value={did} />
    </Card>
  );
}
