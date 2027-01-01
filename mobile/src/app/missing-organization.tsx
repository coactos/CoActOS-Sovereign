/** Brings an organization the person already belongs to back into the list at the top, by its address. */
import { useState } from 'react';
import { useRouter } from 'expo-router';
import { useBack } from '../go-back';
import { orgAddress } from '../restore-rules';
import { waitingForChoice } from '../restored-orgs';
import { orgParam } from '../session';
import { shellClient } from '../shell-client';
import { Body, Button, ErrorText, Field, Screen } from '../ui';

export default function MissingOrganization() {
  const router = useRouter();
  const back = useBack('/settings');
  const [address, setAddress] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const find = async () => {
    setBusy(true); setError(null);
    try {
      const { url } = await shellClient().signInTo(orgAddress(address));
      router.replace(((await waitingForChoice([url])).length ? '/restored' : `/org/${orgParam(url)}`) as never);
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };

  return (
    <Screen title="Bring back an organization" onBack={back}
      about={<Body>This is only for an organization that already knows you as a member. To join one for the first time, you need its invitation, or the button to join on its page.</Body>}>
      <Body>Your organizations are in the list at the top of the screen. If one is missing there, for example after restoring an older backup, type its address.</Body>
      <Field label="The organization’s web address" value={address} onChangeText={setAddress} keyboardType="url" autoCapitalize="none" autoCorrect={false} placeholder="acme.example.com" hint="It is in the address bar when you open its page in a browser. A member can tell you too." />
      <ErrorText error={error} />
      <Button label="Bring it back" onPress={() => void find()} busy={busy} disabled={!address.trim()} />
    </Screen>
  );
}
