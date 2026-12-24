/** A person's icon: their picture, or their initials on the colour they chose. Tapping it opens their card. */
import { useContext, useEffect, useState } from 'react';
import { Image, Pressable, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { iconColor, initialsOf, type MemberIcon } from '@coactos/client-core';
import { OrgContext } from './org-context';
import { usePeople } from './people';
import { orgParam } from './session';
import { HEADING, useTheme } from './theme';

export function Avatar({ did, name, icon, size = 36, still }: {
  did: string; name: string | undefined; /** When already known; otherwise it is looked up. */ icon?: MemberIcon; size?: number;
  /** Only a picture: whatever it is part of can be tapped instead. */ still?: boolean;
}) {
  const t = useTheme();
  const router = useRouter();
  const session = useContext(OrgContext)?.session ?? null;
  const known = usePeople().get(did);
  const shown = icon ?? known?.icon ?? null;
  const called = name || known?.displayName || ''; // older servers send a board's people without names
  const picture = shown?.picture ?? null;
  const uri = picture && (picture.startsWith('/') ? (session ? `${session.instance}${picture}` : null) : picture);
  const [broken, setBroken] = useState(false);
  useEffect(() => setBroken(false), [uri]);
  const face = (
    <View style={{ width: size, height: size, borderRadius: size / 2, overflow: 'hidden', alignItems: 'center', justifyContent: 'center', backgroundColor: iconColor(shown, did) }}>
      <Text style={{ color: t.onAccent, fontWeight: '700', fontSize: Math.round(size * 0.4), fontFamily: HEADING }}>{initialsOf(called)}</Text>
      {uri && !broken ? <Image source={{ uri }} onError={() => setBroken(true)} accessibilityIgnoresInvertColors style={{ position: 'absolute', width: size, height: size }} /> : null}
    </View>
  );
  if (still || !session) return <View accessible={false} importantForAccessibility="no-hide-descendants" aria-hidden>{face}</View>;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={called ? `${called}’s card` : 'Member card'} hitSlop={6}
      onPress={() => router.push(`/org/${orgParam(session.instance)}/member/${encodeURIComponent(did)}` as never)}
      style={({ pressed }) => ({ opacity: pressed ? 0.7 : 1 })}>
      {face}
    </Pressable>
  );
}

/** Several people as a row of small icons. */
export function Avatars({ people, size = 30, max = 8 }: { people: ReadonlyArray<{ did: string; displayName?: string }>; size?: number; max?: number }) {
  const t = useTheme();
  const rest = people.length - max;
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 5 }}>
      {people.slice(0, rest > 0 ? max : undefined).map((p) => <Avatar key={p.did} did={p.did} name={p.displayName} size={size} />)}
      {rest > 0 ? <Text style={{ color: t.muted, fontSize: 14, fontWeight: '600' }}>+{rest}</Text> : null}
    </View>
  );
}
