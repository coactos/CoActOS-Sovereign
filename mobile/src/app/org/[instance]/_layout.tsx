/**
 * Organization shell: a stack, exactly like the phone. The web is the same app on
 * a bigger screen — no desktop sidebar, no separate navigation.
 */
import { Redirect, Stack, useLocalSearchParams } from 'expo-router';
import { OrgProvider, useOrg } from '../../../org-context';
import { IS_WEB, orgFromParam } from '../../../session';
import { useTheme } from '../../../ui';

export default function OrgLayout() {
  const { instance } = useLocalSearchParams<{ instance: string }>();
  const url = orgFromParam(instance);
  return (
    <OrgProvider instance={url}>
      <Shell />
    </OrgProvider>
  );
}

function Shell() {
  const t = useTheme();
  const { signedOut } = useOrg();
  // A plain browser that is not linked yet goes to the linking screen.
  if (IS_WEB && signedOut) return <Redirect href="/link" />;
  return (
    <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: t.bg } }} />
  );
}
