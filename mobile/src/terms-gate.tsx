/** Nothing can be written or sent on a phone where the terms of use were not accepted. */
import { Linking, StyleSheet, View } from 'react-native';
import { CONTACT, PRIVACY_URL, TERMS, TERMS_DATE, terms } from './terms';
import { Body, Button, Note, Screen, SectionTitle, useTheme } from './ui';

export function TermsText() {
  return (
    <>
      {TERMS.map(([title, text]) => <View key={title}><SectionTitle>{title}</SectionTitle><Body>{text}</Body></View>)}
      <SectionTitle>Your data</SectionTitle><Body>The privacy policy says what is kept about you, who can see it, and how to have it deleted.</Body>
      <Button label="Read the privacy policy" kind="link" onPress={() => void Linking.openURL(PRIVACY_URL)} />
      <SectionTitle>Contact</SectionTitle><Body>{CONTACT}</Body>
      <Note>{`From ${new Date(`${TERMS_DATE}T12:00:00`).toLocaleDateString(undefined, { dateStyle: 'long' })}`}</Note>
    </>
  );
}

export function TermsGate() {
  const t = useTheme();
  return (
    <View style={[StyleSheet.absoluteFill, { backgroundColor: t.bg }]}>
      <Screen title="Terms of use" footer={<Button full label="I agree" onPress={terms.accept} />}>
        <Body muted>Please read this once. It is about how people treat each other here.</Body>
        <TermsText />
      </Screen>
    </View>
  );
}
