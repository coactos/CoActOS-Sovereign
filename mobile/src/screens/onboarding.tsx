/** First run: create a new VTA (with recovery phrase) or restore one. */
import { useMemo, useState } from 'react';
import { Text, View } from 'react-native';
import { candidateSigningKeys, VtaLayerError } from '@coactos/vta-core';
import { InstanceClient, decodeLog } from '@coactos/client-core';
import { getDevice } from '../device';
import { Body, Button, Card, ErrorText, Field, Screen, useTheme } from '../ui';

export function WelcomeScreen({ onCreate, onRestore }: { onCreate: () => void; onRestore: () => void }) {
  return (
    <Screen title="Welcome to CoActOS">
      <Body>
        CoActOS uses your own digital identity, a VTA, to take part in your organizations. It lives on this phone,
        not on anyone’s server, and it works with other apps built on the P2P Trust Stack.
      </Body>
      <Button label="Create my identity" onPress={onCreate} />
      <Button label="Restore from recovery phrase" kind="secondary" onPress={onRestore} />
    </Screen>
  );
}

export function CreateIdentityScreen({ onBack, onCreated }: { onBack: () => void; onCreated: (mnemonic: string) => void }) {
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const create = async () => {
    setBusy(true);
    setError(null);
    try {
      const { vta } = await getDevice();
      const created = await vta.createVta(name);
      onCreated(created.mnemonic);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };
  return (
    <Screen title="Create your identity" onBack={onBack}>
      <Body muted>This is the name people will see. You can use a different display name in each organization.</Body>
      <Field label="Your name" value={name} onChangeText={setName} autoCapitalize="words" autoFocus maxLength={80} returnKeyType="done" onSubmitEditing={create} />
      <ErrorText error={error} />
      <Button label="Create" onPress={create} busy={busy} disabled={!name.trim()} />
    </Screen>
  );
}

/** Show the 24 words, then check three of them before continuing. */
export function RecoveryPhraseScreen({ mnemonic, onDone, confirm = true }: { mnemonic: string; onDone: () => void; confirm?: boolean }) {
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
      <Screen title="Check your recovery phrase" onBack={() => setChecking(false)}>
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
    <Screen title="Your recovery phrase">
      <Body>
        These 24 words are the only way to recover your identity if you lose this phone. Write them down on paper and keep
        them somewhere safe. Anyone with these words can act as you. Never share them, and never type them into a website.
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

/** Restore: recovery phrase + the address of an organization you belong to (which serves your identity log). */
export function RestoreScreen({ onBack, onRestored }: { onBack: () => void; onRestored: () => void }) {
  const [phrase, setPhrase] = useState('');
  const [instance, setInstance] = useState('https://');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const restore = async () => {
    setBusy(true);
    setError(null);
    try {
      const url = instance.trim().replace(/\/+$/, '');
      const api = new InstanceClient(url);
      const keys = await candidateSigningKeys(phrase, 4);
      let did: string | null = null;
      for (const k of keys) {
        try {
          did = (await api.lookupByKey(Buffer.from(k).toString('base64'))).did;
          break;
        } catch { /* try the next rotation index */ }
      }
      if (!did) throw new VtaLayerError('That organization does not know an identity for this recovery phrase.');
      const { rotationLog } = await api.didLog(did);
      const device = await getDevice();
      await device.vta.restoreFromSeedPhrase(phrase, did, decodeLog(rotationLog), name || 'Me');
      const me = await device.client.client(url).me(await device.client.accessToken(url));
      await device.instances.save({ url, orgName: me.org.name, role: me.isOrgAdmin ? 'founding_admin' : 'member' });
      onRestored();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  return (
    <Screen title="Restore your identity" onBack={onBack}>
      <Field label="Recovery phrase (24 words)" value={phrase} onChangeText={setPhrase} multiline autoCapitalize="none" autoCorrect={false} />
      <Field label="An organization you belong to" value={instance} onChangeText={setInstance} autoCapitalize="none" autoCorrect={false} keyboardType="url" />
      <Field label="Your name" value={name} onChangeText={setName} autoCapitalize="words" />
      <ErrorText error={error} />
      <Button label="Restore" onPress={restore} busy={busy} disabled={phrase.trim().split(/\s+/).length !== 24 || !/^https?:\/\/./.test(instance.trim())} />
    </Screen>
  );
}
