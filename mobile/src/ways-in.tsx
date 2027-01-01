/** The ways to an organization: an invitation, the public directory, one of your own, or the sample to look around in. */
import { Linking } from 'react-native';
import { useRouter } from 'expo-router';
import { PlusIcon, ScanIcon, SearchIcon, SparkIcon } from './icons';
import { Row, useTheme } from './ui';

const DIRECTORY = 'https://directory.coactos.com';
const START = 'https://sovereign.coactos.com';
/** A public organization with made-up content. */
const SAMPLE = 'https://demo.coactos.com';

export function WaysIn() {
  const t = useTheme();
  const router = useRouter();
  const visit = (url: string) => void Linking.openURL(url);
  return (
    <>
      <Row icon={<ScanIcon color={t.accent} size={20} />} title="I have an invitation" subtitle="Scan its code, or paste its link" onPress={() => router.push('/add' as never)} />
      <Row icon={<SearchIcon color={t.accent} size={20} />} title="Find an organization" subtitle="See who is there at directory.coactos.com" onPress={() => visit(DIRECTORY)} />
      <Row icon={<PlusIcon color={t.accent} size={20} />} title="Start an organization" subtitle="Have it hosted, or host it yourself. See how at sovereign.coactos.com" onPress={() => visit(START)} />
      <Row icon={<SparkIcon color={t.accent} size={20} />} title="Look around first" subtitle="Join a sample organization with made-up content" onPress={() => visit(SAMPLE)} />
    </>
  );
}
