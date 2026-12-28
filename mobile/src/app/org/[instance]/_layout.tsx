/**
 * Organization shell: a stack, exactly like the phone. The web is the same app on
 * a bigger screen — no desktop sidebar, no separate navigation.
 */
import { Redirect, Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { OrgProvider, useOrg } from '../../../org-context';
import { IS_WEB, orgFromParam } from '../../../session';
import { Screen, useTheme } from '../../../ui';
import { useStanding, VersionNotice } from '../../../version-notice';

export default function OrgLayout() {
  const { instance } = useLocalSearchParams<{ instance: string }>();
  const url = orgFromParam(instance);
  return (
    <OrgProvider instance={url}>
      <Shell url={url} />
    </OrgProvider>
  );
}

function Shell({ url }: { url: string }) {
  const router = useRouter();
  const { standing } = useStanding(url);
  const { name } = useOrg();
  const t = useTheme();
  const { signedOut } = useOrg();
  // A plain browser that is not linked yet goes to the linking screen.
  if (IS_WEB && signedOut) return <Redirect href="/link" />;
  if (standing === 'app-too-old') return <Screen title={name ?? 'Organization'} onBack={() => router.replace('/spaces')}><VersionNotice org={url} name={name ?? 'This organization'} admin={false} /></Screen>;
  return (
    <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: t.bg } }} />
  );
}
