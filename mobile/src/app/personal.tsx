/**
 * The Personal Space: the person's own documents, links, skills, profiles and agents, kept on this
 * device (P3a) and belonging to no organization. One line for each, which opens into its list.
 * Selected in the pull-down at the top; `?back=1` opens it on top of another screen without
 * changing what is selected.
 */
import { useCallback, useState } from 'react';
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { DocumentsSection } from '../documents-section';
import { GettingStarted } from '../getting-started';
import { SettingsIcon } from '../icons';
import { MyProfilesSection } from '../my-profiles-section';
import { OwnAgentsSection } from '../own-agents-section';
import { PERSONAL_PLACE } from '../place';
import { RestoredNotice } from '../restored-notice';
import { IS_WEB, knownOrgs, orgParam, WEB_INSTANCE } from '../session';
import { currentOrg } from '../shell-client';
import { SkillsSection } from '../skills-section';
import { TabScreen } from '../tabs';
import { Body, Button, IconButton, Screen, useTheme } from '../ui';

const ABOUT = (
  <>
    <Body>This space is yours. Keep your own notes and links here, say what you are good at, and choose how each organization sees you.</Body>
    <Body>Your documents stay on this phone. Your organizations see your skills, unless you hide one, and the one profile you choose for each.</Body>
    <Body>Press + to add something, or the line itself to open its list.</Body>
  </>
);

export default function Personal() {
  const t = useTheme();
  const router = useRouter();
  const { back } = useLocalSearchParams<{ back?: string }>();
  const [orgs, setOrgs] = useState<Array<{ url: string; orgName: string }>>([]);
  useFocusEffect(useCallback(() => {
    if (IS_WEB) return;
    if (!back) currentOrg.set(PERSONAL_PLACE);
    knownOrgs().then(setOrgs, () => setOrgs([]));
  }, [back]));

  if (IS_WEB) return <NoPersonalSpaceHere />;

  const content = (
    <>
      <RestoredNotice />
      {back ? null : <GettingStarted />}
      <DocumentsSection orgs={orgs} />
      <SkillsSection />
      <MyProfilesSection orgs={orgs} />
      <OwnAgentsSection orgs={orgs} />
    </>
  );
  return back
    ? <Screen title="My Personal Space" onBack={() => router.back()}>{content}</Screen>
    : (
      <TabScreen active="lobby" title="My Personal Space" about={ABOUT}
        action={<IconButton label="Settings" bordered={false} icon={<SettingsIcon color={t.deep} size={22} />} onPress={() => router.push('/settings' as never)} />}>
        {content}
      </TabScreen>
    );
}

/** A linked browser holds nothing of the person's own, so there is no Personal Space to show in it. */
function NoPersonalSpaceHere() {
  const router = useRouter();
  const base = `/org/${orgParam(WEB_INSTANCE)}`;
  return (
    <Screen title="My Personal Space" onBack={() => router.replace('/spaces')}>
      <Body>Your Personal Space is on your phone, not on this organization’s site.</Body>
      <Body muted>Open the CoActOS app and choose My Personal Space from the list at the top. From this browser you can still open what this organization holds for you:</Body>
      <Button label="Documents an earlier version kept here" kind="secondary" onPress={() => router.push(`${base}/documents` as never)} />
      <Button label="My profile here" kind="secondary" onPress={() => router.push(`${base}/my-profile` as never)} />
      <Button label="My skills here" kind="secondary" onPress={() => router.push(`${base}/skills` as never)} />
    </Screen>
  );
}
