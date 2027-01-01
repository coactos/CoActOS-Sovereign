/** The first things to do for someone new. It goes once they are done, or when the person closes it. */
import { useCallback, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import { CheckIcon, ChevronRightIcon, CloseIcon } from './icons';
import { profile } from './profile';
import { knownOrgs } from './session';
import { Card, CardTitle, IconButton, useTheme } from './ui';

const NEW = 'coactos.new-here';
const CLOSED = 'coactos.started-closed';
const WORDS = 'coactos.words-written';
export const started = {
  /** An identity was made on this phone, so there is someone to show around. */
  begin: (): void => localStorage.setItem(NEW, '1'),
  /** The person has their 24 words on paper: they typed some of them back. */
  wordsWritten: (): void => localStorage.setItem(WORDS, '1'),
  hasWords: (): boolean => localStorage.getItem(WORDS) === '1',
};

export function GettingStarted() {
  const t = useTheme();
  const router = useRouter();
  const [done, setDone] = useState<{ org: boolean; profile: boolean; words: boolean } | null>(null);
  const [closed, setClosed] = useState(() => localStorage.getItem(CLOSED) === '1');
  useFocusEffect(useCallback(() => {
    void (async () => {
      const [orgs, profiles] = await Promise.all([knownOrgs(), profile.listProfiles()]);
      setDone({ org: orgs.length > 0, profile: profiles.length > 0, words: started.hasWords() });
    })().catch(() => { /* the page itself says what is wrong */ });
  }, []));
  if (!done || closed || (done.org && !localStorage.getItem(NEW)) || (done.org && done.profile && done.words)) return null;
  const steps = [
    { title: 'Create your identity', done: true },
    { title: 'Find your people', hint: 'Join an organization, or start one', done: done.org, to: '/find-organization' },
    { title: 'Make your first profile', hint: 'How organizations see you', done: done.profile, to: '/my-profiles?start=new' },
    { title: 'Write down your 24 words', hint: 'They bring you back if this phone is lost', done: done.words, to: '/phrase?confirm=1' },
  ];
  return (
    <Card flush strong>
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingLeft: 16, paddingRight: 8, paddingTop: 10, paddingBottom: 6 }}>
        <CardTitle>Getting started</CardTitle>
        <IconButton label="Close Getting started" bordered={false} icon={<CloseIcon color={t.muted} size={18} />} onPress={() => { localStorage.setItem(CLOSED, '1'); setClosed(true); }} />
      </View>
      {steps.map((s, i) => (
        <Pressable key={s.title} disabled={s.done} onPress={() => router.push(s.to as never)} accessibilityRole="button" accessibilityLabel={s.done ? `${s.title}, done` : s.title}
          style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: s.done ? 48 : 60, paddingHorizontal: 16, paddingVertical: 9, borderTopWidth: i ? 1 : 0, borderTopColor: t.border, backgroundColor: pressed ? t.tint : 'transparent' })}>
          <View style={{ width: 24, height: 24, borderRadius: 12, alignItems: 'center', justifyContent: 'center', borderWidth: s.done ? 0 : 2, borderColor: t.line, backgroundColor: s.done ? t.okTint : 'transparent' }}>
            {s.done ? <CheckIcon color={t.ok} size={16} /> : null}
          </View>
          <View style={{ flex: 1 }}>
            <Text style={{ color: s.done ? t.muted : t.fg, fontSize: 16, lineHeight: 22, fontWeight: '600' }}>{s.title}</Text>
            {s.hint && !s.done ? <Text style={{ color: t.muted, fontSize: 14, lineHeight: 19 }}>{s.hint}</Text> : null}
          </View>
          {s.done ? null : <ChevronRightIcon color={t.muted} size={18} />}
        </Pressable>
      ))}
    </Card>
  );
}
