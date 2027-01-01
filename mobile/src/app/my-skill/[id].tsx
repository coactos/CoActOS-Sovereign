/** One of the person's own skills. `new` adds one. */
import { useLocalSearchParams } from 'expo-router';
import { SkillPage } from '../../skills-section';

export default function MySkill() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return <SkillPage id={id} />;
}
