/** Three short pages for someone who just made their identity: what this is, how to find people, how to keep it safe. */
import { useState, type ReactNode } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { BackupIcon, DocumentIcon, LobbyIcon, LockIcon, MembersIcon } from '../icons';
import { PERSONAL_PLACE } from '../place';
import { currentOrg, identityName } from '../shell-client';
import { edge } from '../theme';
import { Body, Button, PageTitle, useTheme } from '../ui';
import { WaysIn } from '../ways-in';

const PAGES = 3;

export default function Welcome() {
  const t = useTheme();
  const router = useRouter();
  const [page, setPage] = useState(0);
  const name = identityName.get().split(' ')[0];
  const done = (then?: string) => {
    currentOrg.set(PERSONAL_PLACE);
    router.replace('/personal' as never);
    if (then) setTimeout(() => router.push(then as never), 0);
  };
  const next = () => setPage(page + 1);

  return (
    <ScrollView key={page} style={{ flex: 1, backgroundColor: t.bg }} contentContainerStyle={{ flexGrow: 1, width: '100%', maxWidth: 480, alignSelf: 'center', paddingHorizontal: 24, paddingTop: edge('top', { more: 20 }), paddingBottom: edge('bottom', { more: 20 })}}>
      <View accessible accessibilityLabel={`Page ${page + 1} of ${PAGES}`} style={{ flexDirection: 'row', gap: 6, marginBottom: 20 }}>
        {Array.from({ length: PAGES }, (_, i) => <View key={i} style={{ width: i === page ? 24 : 8, height: 8, borderRadius: 4, backgroundColor: i === page ? t.accent : t.line }} />)}
      </View>
      {page === 0 ? (
        <>
          <PageTitle>{name ? `Welcome, ${name}` : 'Welcome'}</PageTitle>
          <Body muted>CoActOS is where you and your groups get things done. It starts with a space of your own.</Body>
          <Point icon={<LobbyIcon color={t.accent} size={22} />} title="Your Personal Space">Your documents, links, skills and profiles, kept on this phone. It is there even before you join anything.</Point>
          <Point icon={<MembersIcon color={t.accent} size={22} />} title="Your organizations">Groups you join or start. Each has its own chats, tasks, decisions and votes.</Point>
          <Point icon={<LockIcon color={t.accent} size={22} />} title="You decide what they see">Each organization gets one profile you choose, and the skills you do not hide from it. Your documents stay with you.</Point>
          <Bottom><Button full label="Next" onPress={next} /><Button full label="Skip" kind="ghost" onPress={() => done()} /></Bottom>
        </>
      ) : page === 1 ? (
        <>
          <PageTitle>Find your people</PageTitle>
          <Body muted>Organizations are where CoActOS comes to life. You can be in as many as you like, now or later.</Body>
          <WaysIn />
          <Bottom><Button full label="Next" onPress={next} /></Bottom>
        </>
      ) : (
        <>
          <PageTitle>Only you hold the key</PageTitle>
          <Body muted>Nobody can reset your identity for you, not even us. Two things keep it safe.</Body>
          <Point icon={<DocumentIcon color={t.accent} size={22} />} title="Your 24 words">Write them on paper. They bring your identity back if you lose this phone.</Point>
          <Point icon={<BackupIcon color={t.accent} size={22} />} title="A backup file">It holds your documents, skills and profiles. The app reminds you when it is time for one.</Point>
          <Bottom><Button full label="Show my 24 words" onPress={() => done('/phrase?confirm=1')} /><Button full label="Later" kind="ghost" onPress={() => done()} /></Bottom>
        </>
      )}
    </ScrollView>
  );
}

function Point({ icon, title, children }: { icon: ReactNode; title: string; children: string }) {
  const t = useTheme();
  return (
    <View style={{ flexDirection: 'row', gap: 14, marginTop: 14 }}>
      <View style={{ width: 46, height: 46, borderRadius: 14, alignItems: 'center', justifyContent: 'center', backgroundColor: t.tint }}>{icon}</View>
      <View style={{ flex: 1 }}>
        <Text style={{ color: t.fg, fontSize: 17, lineHeight: 23, fontWeight: '700' }}>{title}</Text>
        <Text style={{ color: t.muted, fontSize: 15, lineHeight: 22 }}>{children}</Text>
      </View>
    </View>
  );
}

/** The buttons, at the bottom of the screen when there is room. */
function Bottom({ children }: { children: ReactNode }) {
  return <View style={{ flexGrow: 1, justifyContent: 'flex-end', paddingTop: 28, gap: 10 }}>{children}</View>;
}
