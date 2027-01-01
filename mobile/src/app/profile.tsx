/** Profile (P4): your card in the organization selected at the top, your profiles, your identity and the way to the settings. */
import { useCallback, useState } from 'react';
import { useFocusEffect, useRouter } from 'expo-router';
import { VERSION } from '@coactos/client-core';
import { MyOrgCard } from '../card-editor';
import { LockIcon, MembersIcon, SettingsIcon } from '../icons';
import { OrgProvider, useOrg } from '../org-context';
import { placeFor } from '../place';
import { profile } from '../profile';
import { MyProfilesSection } from '../my-profiles-section';
import { IS_WEB, knownOrgs, orgParam, WEB_INSTANCE } from '../session';
import { currentOrg } from '../shell-client';
import { TabScreen } from '../tabs';
import { AppearanceChoice } from '../appearance-choice';
import { Card, CardTitle, ErrorText, Identifier, ListSection, Note, Row, SectionPart, SectionRow, SectionTitle, ShortList, Body, useTheme } from '../ui';

const ABOUT = <Body>{`How others see you. Every organization has a card for you, with the picture and name you choose there${IS_WEB ? '.' : ', and gets one of your profiles.'}`}</Body>;

export default function Profile() {
  const t = useTheme();
  const router = useRouter();
  const [me, setMe] = useState<{ did?: string; name?: string | null } | null>(null);
  const [orgs, setOrgs] = useState<Array<{ url: string; orgName: string }>>([]);
  const [error, setError] = useState<string | null>(null);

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
    <TabScreen active="profile" title="Profile" about={ABOUT}>
      <ErrorText error={error} />
      {here ? <OrgProvider key={here} instance={here}><CardHere /></OrgProvider> : null}
      {IS_WEB ? <><SectionTitle>Settings</SectionTitle><AppearanceChoice /></> : (
        <>
          {here ? <SectionTitle>More about you</SectionTitle> : null}
          {others.length ? (
            <ListSection icon={<MembersIcon color={t.accent} size={22} />} title={here ? 'My other cards' : 'My cards'} summary={`In ${others.length} ${here ? 'other ' : ''}organization${others.length === 1 ? '' : 's'}`}
              about="You have a card in every organization you belong to. Each can have its own picture, name and profile.">
              <ShortList items={others} things="organizations" render={(o) => <SectionRow key={o.url} title={o.orgName} onPress={() => router.push(`/org/${orgParam(o.url)}/my-profile` as never)} />} />
            </ListSection>
          ) : null}
          <MyProfilesSection orgs={orgs} only />
          {me?.did ? (
            <ListSection icon={<LockIcon color={t.accent} size={22} />} title="My identity" summary={me.name || 'On this phone'}
              about="It proves that what you sign is really yours. The long code is its public name, which you can show to anyone. Its keys stay on this phone, never on a server.">
              <SectionPart><Identifier value={me.did} /></SectionPart>
            </ListSection>
          ) : null}
          <Row icon={<SettingsIcon color={t.accent} size={22} />} title="Settings" subtitle="Backup, unlocking, organizations" onPress={() => router.push('/settings' as never)} />
        </>
      )}
      <Note>{`CoActOS ${VERSION}`}</Note>
    </TabScreen>
  );
}

function CardHere() {
  const { me, name } = useOrg();
  return (
    <>
      {name ? <SectionTitle>{`Your card in ${name}`}</SectionTitle> : null}
      <MyOrgCard folded />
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
