/** The way back from a page outside the organizations: to the page before, or to `home` where there is none (opened by a link or a reload). */
import { useRouter } from 'expo-router';

export function useBack(home: '/profile' | '/connections' | '/personal' | '/settings' = '/profile'): () => void {
  const router = useRouter();
  return () => (router.canGoBack() ? router.back() : router.replace(home as never));
}
