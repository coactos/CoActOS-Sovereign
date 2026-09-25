/**
 * One agreement: the text in force (or being signed), who has signed and who
 * still needs to, earlier versions, and (for managers) drafting and publishing.
 */
import { useEffect, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { AGREEMENT_KINDS } from '@coactos/client-core';
import { useLoad } from '../../../../use-load';
import { IS_WEB, orgParam } from '../../../../session';
import { artifactDigestHint } from '../../../../decision-client';
import { Badge, Body, Button, Card, ErrorText, Field, Markdown, Screen, SectionTitle, useTheme } from '../../../../ui';

const VERSION_WORDS: Record<string, string> = {
  draft: 'Draft', pending: 'Being signed', active: 'In force', superseded: 'Replaced', retired: 'Retired',
};

export default function Agreement() {
  const t = useTheme();
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id: string }>();
  const { data, error, act, session } = useLoad((s, tok) => s.api.agreement(tok, id), [id]);
  const base = session ? `/org/${orgParam(session.instance)}` : '';
  const [shown, setShown] = useState<number | null>(null);
  const [editing, setEditing] = useState(false);
  const [draftText, setDraftText] = useState('');
  const [draftTitle, setDraftTitle] = useState('');
  const [note, setNote] = useState('');
  const [withdrawing, setWithdrawing] = useState(false);
  const [reason, setReason] = useState('');
  const [confirmRetire, setConfirmRetire] = useState(false);
  const draft = data?.versions.find((v) => v.status === 'draft');
  useEffect(() => {
    if (draft && !editing) { setDraftText(draft.content); setDraftTitle(draft.title); setNote(draft.changeNote); }
  }, [draft?.content, draft?.title, editing]);

  if (!data) return <Screen title="Agreement" onBack={() => router.back()}><ErrorText error={error} /></Screen>;
  const { agreement: a, versions, you } = data;
  const focus = versions.find((v) => v.version === data.focusVersion) ?? null;
  const v = versions.find((x) => x.version === (shown ?? focus?.version ?? draft?.version)) ?? versions[versions.length - 1];
  const ratification = focus?.ratification;

  const sign = () => void act(async (s, tok) => {
    const r = await s.api.requestAgreementSignature(tok, id);
    router.push(`${base}/sign/${r.ceremonyId}` as never);
  });

  return (
    <Screen title={v.title} onBack={() => router.back()}>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', marginBottom: 8 }}>
        <Badge label={AGREEMENT_KINDS[a.kind]} />
        {a.circleName ? <Badge label={a.circleName} /> : null}
        <Badge label={`v${v.version} · ${VERSION_WORDS[v.status]}`} tone={v.status === 'active' ? 'ok' : v.status === 'pending' ? 'accent' : 'muted'} />
      </View>
      <Text style={{ color: t.muted, fontSize: 13, marginBottom: 8 }}>
        Signed by {a.signerScope === 'group' ? `everyone in ${a.circleName}` : a.signerScope === 'org' ? 'everyone in the organization' : a.namedSigners.map((p) => p.displayName).join(', ')}
        {' · '}takes effect when {a.threshold === 'all' ? 'everyone has' : 'a majority has'} signed
      </Text>
      <ErrorText error={error} />

      {you.needToSign && focus && !a.retired ? (
        <Card>
          <Text style={{ color: t.fg, fontWeight: '600' }}>
            {focus.status === 'pending' ? `Version ${focus.version} is waiting for your signature` : 'This agreement is in force; you have not signed it yet'}
          </Text>
          {IS_WEB
            ? <Body muted style={{ marginTop: 4, marginBottom: 0 }}>Sign it in the CoActOS app on your phone.</Body>
            : <Button label="Review and sign" onPress={sign} />}
        </Card>
      ) : null}
      {ratification ? (
        <Text style={{ color: t.muted, fontSize: 13, marginBottom: 8 }}>
          Version {focus!.version}: {ratification.signed} of {ratification.required} signed · {ratification.needed} needed to take effect
        </Text>
      ) : null}

      {editing && draft ? (
        <Card>
          <Field label="Title" value={draftTitle} onChangeText={setDraftTitle} maxLength={200} />
          <Field label="Text" value={draftText} onChangeText={setDraftText} multiline maxLength={100000} />
          <Field label="What changed (optional)" value={note} onChangeText={setNote} maxLength={1000} />
          <View style={{ flexDirection: 'row', gap: 12 }}>
            <View style={{ flex: 1 }}><Button label="Save draft" onPress={() => void act((s, tok) => s.api.editAgreementDraft(tok, id, { title: draftTitle, content: draftText, changeNote: note })).then((ok) => ok && setEditing(false))} /></View>
            <View style={{ flex: 1 }}><Button label="Cancel" kind="secondary" onPress={() => setEditing(false)} /></View>
          </View>
        </Card>
      ) : (
        <Card>
          {v.changeNote ? <Text style={{ color: t.muted, fontSize: 13, marginBottom: 6 }}>Changes: {v.changeNote}</Text> : null}
          <Markdown text={v.content} />
          {v.artifact ? <Text style={{ color: t.muted, fontSize: 12, marginTop: 8 }}>Fingerprint of the signed text: {artifactDigestHint(v.artifact)}</Text> : null}
        </Card>
      )}

      {v.status !== 'draft' ? (
        <>
          <SectionTitle>Signatures on version {v.version}</SectionTitle>
          {v.signers.map((s) => (
            <View key={s.did} style={{ flexDirection: 'row', alignItems: 'center', paddingVertical: 4 }}>
              <Text style={{ color: s.currentMember ? t.fg : t.muted, flex: 1 }}>
                {s.displayName}{s.currentMember ? '' : ' (no longer a signer)'}
              </Text>
              {s.status === 'signed'
                ? <Badge label={`✓ ${new Date(s.signedAt!).toLocaleDateString()}`} tone="ok" />
                : <Badge label={s.status === 'withdrawn' ? 'Withdrew' : 'Not yet'} tone={s.status === 'withdrawn' ? 'danger' : 'muted'} />}
            </View>
          ))}
        </>
      ) : null}

      {you.signature?.signedAt && focus && v.version === focus.version && !a.retired ? (
        withdrawing ? (
          <>
            <Field label="Why are you withdrawing? (optional)" value={reason} onChangeText={setReason} maxLength={1000} />
            <Button label="Withdraw my signature" kind="secondary" onPress={() => void act((s, tok) => s.api.withdrawAgreementSignature(tok, id, reason)).then(() => setWithdrawing(false))} />
          </>
        ) : <Button label="Withdraw my signature" kind="link" onPress={() => setWithdrawing(true)} />
      ) : null}

      {you.canManage && !a.retired ? (
        <Card>
          <Text style={{ color: t.fg, fontWeight: '600' }}>Manage</Text>
          {draft ? (
            <>
              {!editing ? <Button label={`Edit draft (v${draft.version})`} kind="secondary" onPress={() => { setShown(draft.version); setEditing(true); }} /> : null}
              <Button label={`Publish v${draft.version} for signing`} onPress={() => void act((s, tok) => s.api.agreementAction(tok, id, 'publish'))} />
              <Text style={{ color: t.muted, fontSize: 12, marginTop: 4 }}>Publishing freezes the text. {focus?.status === 'active' ? `Version ${focus.version} stays in force until the new one takes effect.` : ''}</Text>
            </>
          ) : <Button label="Start a new version" kind="secondary" onPress={() => void act((s, tok) => s.api.agreementAction(tok, id, 'new-version'))} />}
          {confirmRetire
            ? <Button label="Yes, retire it (revokes all signatures)" kind="secondary" onPress={() => void act((s, tok) => s.api.agreementAction(tok, id, 'retire'))} />
            : <Button label="Retire this agreement" kind="link" onPress={() => setConfirmRetire(true)} />}
        </Card>
      ) : null}

      {versions.length > 1 ? (
        <>
          <SectionTitle>Versions</SectionTitle>
          {[...versions].reverse().map((x) => (
            <Pressable key={x.version} onPress={() => { setShown(x.version); setEditing(false); }} accessibilityRole="button" style={{ paddingVertical: 6 }}>
              <Text style={{ color: x.version === v.version ? t.accent : t.fg }}>
                v{x.version} · {VERSION_WORDS[x.status]}{x.ratifiedAt ? ` · in force from ${new Date(x.ratifiedAt).toLocaleDateString()}` : ''}{x.changeNote ? ` · ${x.changeNote}` : ''}
              </Text>
            </Pressable>
          ))}
        </>
      ) : null}
    </Screen>
  );
}
