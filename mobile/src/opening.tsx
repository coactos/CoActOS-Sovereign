/** The pages someone sees before they are in: the logo, one title and what to do, in the middle of the screen. */
import type { ReactNode } from 'react';
import { Image, Pressable, ScrollView, Text, View } from 'react-native';
import { ChevronLeftIcon } from './icons';
import { CONTROL, HEADING, edge, useTheme } from './theme';

export function Opening({ title, onBack, children }: { title: string; onBack?: () => void; children: ReactNode }) {
  const t = useTheme();
  return (
    // Grows to the height of the screen, so the content sits in the middle, and scrolls when a keyboard leaves too little room.
    <ScrollView style={{ flex: 1, backgroundColor: t.bg }} keyboardShouldPersistTaps="handled"
      contentContainerStyle={{ flexGrow: 1, alignItems: 'center', paddingTop: edge('top'), paddingBottom: edge('bottom', { least: 24 }), paddingHorizontal: 24 }}>
      <View style={{ width: '100%', maxWidth: 380, minHeight: CONTROL }}>
        {onBack ? (
          <Pressable onPress={onBack} accessibilityRole="button" hitSlop={8} style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start', height: CONTROL, marginLeft: -6, opacity: pressed ? 0.6 : 1 })}>
            <ChevronLeftIcon color={t.accent} size={22} />
            <Text style={{ color: t.accent, fontSize: 16, fontWeight: '600', marginLeft: 2 }}>Back</Text>
          </Pressable>
        ) : null}
      </View>
      <View style={{ width: '100%', maxWidth: 380, flexGrow: 1, justifyContent: 'center' }}>
        <Image source={require('../assets/logo.png')} accessibilityLabel="CoActOS" style={{ width: 128, height: 128, resizeMode: 'contain', alignSelf: 'center', marginBottom: 18 }} />
        <Text accessibilityRole="header" style={{ color: t.deep, fontFamily: HEADING, fontSize: 28, lineHeight: 34, fontWeight: '800', letterSpacing: -0.4, textAlign: 'center', marginBottom: 12 }}>{title}</Text>
        {children}
      </View>
      <View style={{ height: CONTROL }} />
    </ScrollView>
  );
}

/** A line of text in the middle. */
export function Words({ children, muted }: { children: ReactNode; muted?: boolean }) {
  const t = useTheme();
  return <Text style={{ color: muted ? t.muted : t.fg, fontSize: 16, lineHeight: 23, textAlign: 'center', marginBottom: 18 }}>{children}</Text>;
}

/** Buttons under each other, as wide as the page. */
export function Choices({ children }: { children: ReactNode }) {
  return <View style={{ gap: 10, marginTop: 2, marginBottom: 18 }}>{children}</View>;
}
