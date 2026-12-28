/** Profile (P4): your card in the organization selected at the top, your profiles, your identity and the settings of this device. */
import { useCallback, useState } from 'react';
import { Linking } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import { VERSION } from '@coactos/client-core';
import { biometricSupport, enrolledAgent, forgetBiometric, type BiometricSupport } from '../biometric';
import { MyOrgCard } from '../card-editor';
import { CloseIcon, DocumentIcon, InfoIcon, LinkIcon, LockIcon, ProfileIcon, ScanIcon } from '../icons';
import { OrgProvider, useOrg } from '../org-context';
import { placeFor } from '../place';
import { profile } from '../profile';
import { ProfilesSection } from '../profiles-section';
import { IS_WEB, knownOrgs, orgParam, WEB_INSTANCE } from '../session';
import { currentOrg } from '../shell-client';
import { TabScreen } from '../tabs';
import { PRIVACY_URL } from '../terms';
import { appearance, useAppearance, type Appearance } from '../theme';
import { Body, Button, Card, CardTitle, ErrorText, Identifier, Note, Row, SectionTitle, Segmented, useTheme } from '../ui';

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

      <SectionTitle>Settings</SectionTitle>
      <AppearanceChoice />
      {IS_WEB ? null : (
        <>
          <UnlockChoice />
          <Row icon={<LockIcon color={t.accent} size={20} />} title="Recovery phrase" subtitle="The words that bring your identity back" onPress={() => router.push('/phrase')} />
          <Row icon={<DocumentIcon color={t.accent} size={20} />} title="Back up this phone" onPress={() => router.push('/personal?back=1' as never)} />
          <Row icon={<LinkIcon color={t.accent} size={20} />} title="Connect to an organization" onPress={() => router.push('/connect-org')} />
          <Row icon={<ScanIcon color={t.accent} size={20} />} title="Scan a code" onPress={() => router.push('/add')} />
          <Row icon={<InfoIcon color={t.accent} size={20} />} title="Diagnostics" onPress={() => router.push('/diagnostics')} />
          <Row icon={<DocumentIcon color={t.accent} size={20} />} title="Terms of use" onPress={() => router.push('/terms' as never)} />
          <Row icon={<DocumentIcon color={t.accent} size={20} />} title="Privacy policy" subtitle="Opens in your browser" onPress={() => void Linking.openURL(PRIVACY_URL)} />
          <Row icon={<CloseIcon color={t.danger} size={20} />} title="Delete my identity" subtitle="From this phone and from every organization" onPress={() => router.push('/delete-identity' as never)} />
        </>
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

function AppearanceChoice() {
  const now = useAppearance();
  return (
    <Card>
      <Segmented<Appearance> label="Appearance" value={now} onChange={appearance.set} options={[['light', 'Light'], ['dark', 'Dark']]} />
      <Note>{`Only on this ${IS_WEB ? 'browser' : 'device'}.`}</Note>
    </Card>
  );
}

/** Opening the app with a fingerprint or face, where this device can. */
function UnlockChoice() {
  const [bio, setBio] = useState<BiometricSupport>({ available: false, label: 'biometrics' });
  const [enrolled, setEnrolled] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useFocusEffect(useCallback(() => {
    void biometricSupport().then((b) => { setBio(b); setEnrolled(enrolledAgent()); }).catch((e: Error) => setError(e.message));
  }, []));
  if (!bio.available) return <ErrorText error={error} />;
  return (
    <Card>
      <CardTitle>{`Unlock with ${bio.label}`}</CardTitle>
      <Note>{enrolled ? 'On. Your passphrase works too.' : 'Off. It is offered the next time you unlock with your passphrase.'}</Note>
      <ErrorText error={error} />
      {enrolled ? <Button label="Turn it off" kind="secondary" onPress={() => void forgetBiometric().then(() => setEnrolled(null)).catch((e: Error) => setError(e.message))} /> : null}
    </Card>
  );
}
