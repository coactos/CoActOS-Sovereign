/** Notifications have one page for every organization; this address still leads there. */
import { Redirect } from 'expo-router';

export default function OrgNotifications() {
  return <Redirect href={'/notifications' as never} />;
}
