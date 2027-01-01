/** A Space's links (assets in the code, D-34): what its members put here or shared from their own links. */
import { useState } from 'react';
import { Linking, Pressable, Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import type { SpaceAsset } from '@coactos/client-core';
import { useLoad } from '../../../use-load';
import { shortAddress, typedAddress, webAddress } from '../../../own-link';
import { shareStore } from '../../../personal-space';
import { IS_WEB } from '../../../session';
import { Actions, Body, Button, Card, ErrorText, Field, Fold, IconButton, Note, Screen, useTheme } from '../../../ui';

export default function Links() {
  const t = useTheme();
  const router = useRouter();
  const { circleId } = useLocalSearchParams<{ circleId?: string }>();
  const { data, error, act } = useLoad(async (s, tok) => {
    const list = circleId ? await s.api.spaceAssets(tok, circleId) : { assets: [] };
    return { ...list, own: IS_WEB ? [] : await shareStore.list() };
  }, [circleId]);
  const [adding, setAdding] = useState(false);
  const [open, setOpen] = useState<string | null>(null);

  return (
    <Screen title="Links" onBack={() => router.back()}>
      <ErrorText error={error} />
      <Body muted>Everyone here can open these. You can also share one from My Personal Space.</Body>
      {data && data.canAdd === false ? <Body muted>Adding links here is for some of its members. Its rules say whom.</Body> : null}
      {adding ? (
        <LinkForm save="Add" onCancel={() => setAdding(false)}
          onSave={(v) => act((s, tok) => s.api.createSpaceAsset(tok, circleId!, { ...v, kind: webAddress(v.contentRef) ? 'external' : 'file' })).then((ok) => { if (ok) setAdding(false); })} />
      ) : data && data.canAdd !== false ? <Button label="Add a link" onPress={() => setAdding(true)} /> : null}
      {data && !data.assets.length ? <Body muted>Nothing here yet.</Body> : null}
      {data?.assets.map((a) => (
        <LinkCard key={a.id} a={a} open={open === a.id} onToggle={() => setOpen(open === a.id ? null : a.id)}
          own={data.own.find((s) => s.id === a.shareId)?.itemUuid ?? null}
          onChange={(v) => act((s, tok) => s.api.updateSpaceAsset(tok, circleId!, a.id, v)).then((ok) => { if (ok) setOpen(null); })}
          onRemove={() => act((s, tok) => s.api.removeSpaceAsset(tok, circleId!, a.id))} />
      ))}
      <View style={{ height: 8, backgroundColor: t.bg }} />
    </Screen>
  );
}

type Values = { name: string; contentRef: string; contentDigest?: string | null };

function LinkCard({ a, own, open, onToggle, onChange, onRemove }: {
  a: SpaceAsset; /** The link on this phone that this is a copy of. */ own: string | null;
  open: boolean; onToggle: () => void; onChange: (v: Values) => Promise<unknown>; onRemove: () => Promise<unknown>;
}) {
  const t = useTheme();
  const router = useRouter();
  const [doing, setDoing] = useState<'change' | 'remove' | null>(null);
  const web = webAddress(a.contentRef);
  const by = a.mine ? 'you' : a.addedBy?.displayName;
  return (
    <Card>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <Pressable accessibilityRole={web ? 'link' : 'button'} style={{ flex: 1 }} onPress={() => (web ? void Linking.openURL(web) : onToggle())}>
          <Text style={{ color: web ? t.accent : t.fg, fontSize: 16, lineHeight: 22, fontWeight: '600' }}>{a.name}</Text>
          <Text style={{ color: t.muted, fontSize: 14, lineHeight: 19 }}>{shortAddress(a.contentRef)}</Text>
          <Text style={{ color: t.muted, fontSize: 14, lineHeight: 19 }}>{`${by ? `${a.shared ? 'Shared' : 'Added'} by ${by} · ` : ''}${new Date(a.createdAt).toLocaleDateString()}`}</Text>
        </Pressable>
        <IconButton label={`Options for ${a.name}`} bordered={false} icon={<Text style={{ color: t.muted, fontSize: 20, lineHeight: 22 }}>⋯</Text>} onPress={() => { setDoing(null); onToggle(); }} />
      </View>
      {!open ? null : doing === 'change' ? <LinkForm from={a} save="Save" onSave={onChange} onCancel={() => setDoing(null)} />
        : doing === 'remove' ? (
          <>
            <Body style={{ marginTop: 8 }}>{a.shared && a.mine ? 'Take this back from here? Your own link stays on your phone.' : 'Remove this link for everyone here? What it leads to is not touched.'}</Body>
            <Actions even>
              <Button label={a.shared && a.mine ? 'Take it back' : 'Remove it'} kind="danger" onPress={() => void onRemove()} />
              <Button label="Leave it" kind="secondary" onPress={() => setDoing(null)} />
            </Actions>
          </>
        ) : (
          <>
            <Text selectable style={{ color: t.fg, fontSize: 15, lineHeight: 21, marginTop: 8 }}>{a.contentRef}</Text>
            {a.contentDigest ? <Note>{`Fingerprint of the content: ${a.contentDigest}`}</Note> : null}
            {a.shared && !a.mine ? <Note>{`Only ${a.addedBy?.displayName ?? 'whoever shared it'} can change it.`}</Note> : null}
            <Actions>
              {own ? <Button label="Open my link" kind="link" onPress={() => router.push(`/my-link/${own}` as never)} /> : null}
              {a.canChange ? <Button label="Change" kind="link" onPress={() => setDoing('change')} /> : null}
              {a.canRemove ? <Button label={a.shared && a.mine ? 'Take it back' : 'Remove'} kind="link" onPress={() => setDoing('remove')} /> : null}
            </Actions>
          </>
        )}
    </Card>
  );
}

function LinkForm({ from, save, onSave, onCancel }: { from?: SpaceAsset; save: string; onSave: (v: Values) => Promise<unknown>; onCancel: () => void }) {
  const [name, setName] = useState(from?.name ?? '');
  const [where, setWhere] = useState(from?.contentRef ?? '');
  const [digest, setDigest] = useState('');
  const [busy, setBusy] = useState(false);
  const contentRef = typedAddress(where);
  const submit = async () => {
    setBusy(true);
    const moved = from && contentRef !== from.contentRef;
    // A fingerprint is of what was in the old place.
    await onSave({ name: name.trim(), contentRef, ...(digest.trim() ? { contentDigest: digest.trim() } : moved ? { contentDigest: null } : {}) });
    setBusy(false);
  };
  return (
    <View style={{ marginTop: from ? 8 : 0 }}>
      <Field label="Name" value={name} onChangeText={setName} maxLength={200} />
      <Field label="Where it is" hint="A web address, or a few words about where it is kept." value={where} onChangeText={setWhere} autoCapitalize="none" autoCorrect={false} keyboardType="url" placeholder="https://…" />
      <Fold title="More">
        <Field label="Fingerprint of the content (optional)" hint="For a file that must stay exactly as it is." value={digest} onChangeText={setDigest} autoCapitalize="none" autoCorrect={false} placeholder="sha256:…" />
      </Fold>
      <Actions even>
        <Button label={save} busy={busy} disabled={!name.trim() || !where.trim()} onPress={() => void submit()} />
        <Button label="Cancel" kind="secondary" disabled={busy} onPress={onCancel} />
      </Actions>
    </View>
  );
}
