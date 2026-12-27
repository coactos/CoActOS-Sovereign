/** How you appear in this organization: your card, your icon, your name and the profile it gets. */
import { useRouter } from 'expo-router';
import { MyOrgCard } from '../../../card-editor';
import { Screen } from '../../../ui';

export default function MyProfileHere() {
  const router = useRouter();
  return <Screen title="My card" onBack={() => router.back()}><MyOrgCard /></Screen>;
}
