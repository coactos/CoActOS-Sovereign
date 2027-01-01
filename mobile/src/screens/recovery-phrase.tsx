/**
 * The recovery phrase (24 words), shown after creating an identity and on request
 * from Home. (The native onboarding screens that once lived with it are retired.)
 */
import { useMemo, useState } from 'react';
import { Text, View } from 'react-native';
import { Body, Button, Card, ErrorText, Field, Screen, useTheme } from '../ui';

/** Show the 24 words, then check three of them before continuing. */
export function RecoveryPhraseScreen({ mnemonic, onDone, onBack, confirm = true }: { mnemonic: string; onDone: () => void; onBack?: () => void; confirm?: boolean }) {
  const t = useTheme();
  const words = mnemonic.split(' ');
  const [checking, setChecking] = useState(false);
  const picks = useMemo(() => {
    const idx = new Set<number>();
    while (idx.size < 3) idx.add(Math.floor(Math.random() * words.length));
    return [...idx].sort((a, b) => a - b);
  }, [words.length]);
  const [answers, setAnswers] = useState<string[]>(['', '', '']);
  const [error, setError] = useState<string | null>(null);

  if (checking) {
    const check = () => {
      const ok = picks.every((p, i) => answers[i].trim().toLowerCase() === words[p]);
      if (ok) onDone();
      else setError('One or more words do not match. Check your written copy.');
    };
    return (
      <Screen title="Check your 24 words" onBack={() => setChecking(false)}>
        {picks.map((p, i) => (
          <Field key={p} label={`Word #${p + 1}`} value={answers[i]} autoCapitalize="none" autoCorrect={false}
            onChangeText={(v) => { setError(null); setAnswers((a) => a.map((x, j) => (j === i ? v : x))); }} />
        ))}
        <ErrorText error={error} />
        <Button label="Confirm" onPress={check} disabled={answers.some((a) => !a.trim())} />
      </Screen>
    );
  }

  return (
    <Screen title="Your 24 words" onBack={onBack}>
      <Body>
        You need these 24 words to bring your identity back if you lose this phone, and to open a backup file. Write them
        down on paper and keep them somewhere safe. Anyone with these words can act as you. Never share them. Type them only into the CoActOS app, never into a website.
      </Body>
      <Card>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap' }}>
          {words.map((w, i) => (
            <Text key={i} style={{ width: '33%', color: t.fg, fontSize: 15, paddingVertical: 4 }} selectable={false}>
              <Text style={{ color: t.muted }}>{i + 1}. </Text>{w}
            </Text>
          ))}
        </View>
      </Card>
      <Button label={confirm ? 'I’ve written them down' : 'Done'} onPress={() => (confirm ? setChecking(true) : onDone())} />
    </Screen>
  );
}
