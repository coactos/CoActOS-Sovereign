/**
 * Scan or paste a coactos:// link:
 *   setup   → become an organization's founding admin
 *   join    → join by invitation
 *   link    → approve a computer's browser to sign in as you
 *   connect → someone's in-person code: confirm you know each other
 *
 * Uses the shell's in-app camera scanner (`mobile/src/qr-scanner.tsx`): the WebView's
 * `getUserMedia` + jsQR on Android and in a browser, and the native `QrScan` scanner on
 * iOS, where the WKWebView camera fails and stays failed (WebKit bugs 275527 and 252465).
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useBack } from '../go-back';
import { buildCoactosLink, parseCoactosLink, type CoactosLink } from '@coactos/client-core';
import { getDevice } from '../device';
import { orgParam } from '../session';
import { linkUsed } from '../open-link';
import { currentOrg } from '../shell-client';
import { QrScanner } from '../qr-scanner';
import { Body, Button, Card, ErrorText, Field, Screen } from '../ui';

interface Preview {
  link: CoactosLink;
  orgName: string;
  /** For browser links: what the browser said it is, and its key fingerprint. */
  label?: string;
  fingerprint?: string;
}

const ABOUT = (
  <>
    <Body>To join an organization, ask someone there for an invitation. They make one in the app under “For you”, and show you the code or send you the link.</Body>
    <Body>If you are starting an organization, its server gives you a setup link once it is ready.</Body>
    <Body>To use an organization on a computer, open its website there and scan the code it shows.</Body>
  </>
);

export default function Add() {
  const router = useRouter();
  const back = useBack('/personal');
  const params = useLocalSearchParams<{ link?: string }>();
  const [scanning, setScanning] = useState(false);
  const [raw, setRaw] = useState(params.link ?? '');
  const [preview, setPreview] = useState<Preview | null>(null);
  const [displayName, setDisplayName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const handled = useRef(false);

  const inspect = useCallback(async (value: string) => {
    setError(null);
    setScanning(false);
    handled.current = true;
    try {
      const link = parseCoactosLink(value);
      const d = await getDevice();
      if (link.kind === 'connect') {
        // The relayed connect ceremony is retired (D17 / P5): a connection is a
        // standard stack relationship, made from Connections by exchanging OOBIs.
        router.replace('/connections');
        return;
      }
      if (link.kind === 'agent') throw new Error('This link is for the program that runs an AI agent, not for a phone. Give it to that program; you will be asked to sign here.');
      const api = d.client.client(link.instance);
      if (link.kind === 'link') {
        // The code is computed here from the browser's keys, so the instance cannot fake a match.
        const s = await d.client.linkPreview(link.instance, link.token);
        if (s.status !== 'pending') throw new Error(s.status === 'expired' ? 'This sign-in request expired. Reload the page on your computer.' : 'That browser is already linked.');
        setPreview({ link, orgName: s.orgName, label: s.label, fingerprint: s.fingerprint });
      } else if (link.kind === 'setup') {
        setPreview({ link, orgName: (await api.setupChallenge(link.token)).orgName });
      } else {
        // coactos://join (an invitation OR a landing-page open-join ticket) and
        // coactos://apply share the join endpoint. `joinInfo` knows both; `inviteInfo`
        // only knows invitations, which wrongly rejected fresh join/apply tickets.
        const info = await api.joinInfo(link.token);
        if (link.kind === 'apply' && info.mode !== 'apply') throw new Error('That link does not ask you to apply.');
        setPreview({ link, orgName: info.orgName });
      }
      setDisplayName((await d.vta.getVta())?.name ?? '');
    } catch (e) {
      setError((e as Error).message);
    }
  }, [router]);

  useEffect(() => { if (params.link) void inspect(params.link); }, [params.link, inspect]);

  const confirm = async () => {
    if (!preview) return;
    setBusy(true);
    setError(null);
    try {
      const d = await getDevice();
      const { link } = preview;
      if (link.kind === 'link') {
        await d.client.approveLink(link.instance, link.token);
        router.replace(`/org/${orgParam(link.instance)}/devices`);
      } else if (link.kind === 'apply') {
        const applied = await d.client.applyToJoin(link.instance, link.token, displayName);
        // Remember this organization now: once an admin approves the application and
        // this device signs in again, it shows up here as a member (not just a stranger).
        await d.instances.save({ url: applied.instance, orgName: applied.orgName, role: 'member' });
        linkUsed(buildCoactosLink(link));
        setPreview(null);
        setRaw('');
        setDone('Your application to join was sent. The organization’s admins will review it and may ask to meet before they decide.');
      } else {
        let joined: { instance: string; orgName: string; role: 'founding_admin' | 'member' };
        try {
          joined = await d.client.useLink(buildCoactosLink(link), displayName);
        } catch (e) {
          // Already a member — e.g. an application was approved since this device last
          // saw the organization. Adopt it: open it and sign in, rather than erroring.
          const status = (e as { status?: number }).status;
          if (status === 409 && /already a member/i.test((e as Error).message ?? '')) {
            joined = { instance: link.instance, orgName: preview.orgName, role: 'member' };
          } else {
            throw e;
          }
        }
        await d.instances.save({ url: joined.instance, orgName: joined.orgName, role: joined.role });
        linkUsed(buildCoactosLink(link));
        currentOrg.set(joined.instance);
        router.replace(`/org/${orgParam(joined.instance)}`);
      }
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  if (preview) {
    const { link } = preview;
    const host = new URL(link.instance).host;
    if (link.kind === 'link') {
      return (
        <Screen title="Sign in on a computer?" onBack={() => setPreview(null)}>
          <Card>
            <Body style={{ fontWeight: '600', marginBottom: 4 }}>{preview.label}</Body>
            <Body muted style={{ marginBottom: 0 }}>{preview.orgName} · {host}</Body>
          </Card>
          <Body>Check that your computer shows this code:</Body>
          <Card><Body style={{ fontSize: 22, fontWeight: '700', letterSpacing: 2, textAlign: 'center', marginBottom: 0 }}>{preview.fingerprint}</Body></Card>
          <Body muted>
            That browser will be able to act as you in {preview.orgName} for 30 days. It does not receive your identity or keys,
            and you can sign it out any time from this phone.
          </Body>
          <ErrorText error={error} />
          <Button label="Allow this browser" onPress={confirm} busy={busy} />
          <Button label="Cancel" kind="secondary" onPress={() => router.back()} />
        </Screen>
      );
    }
    return (
      <Screen title={link.kind === 'setup' ? 'Set up organization' : link.kind === 'apply' ? 'Apply to join' : 'Join organization'} onBack={() => setPreview(null)}>
        <Card>
          <Body style={{ fontWeight: '600', marginBottom: 4 }}>{preview.orgName}</Body>
          <Body muted style={{ marginBottom: 0 }}>{host}</Body>
        </Card>
        <Body muted>
          {link.kind === 'setup'
            ? 'You will become this organization’s founding admin. Your identity stays on this phone; the organization only receives your public keys.'
            : link.kind === 'apply'
              ? 'Your application, with your public keys, will go to this organization’s admins for review. They may ask to meet before deciding. Nothing else leaves this phone.'
              : 'The organization will receive your public keys and a delegation that lets CoActOS act for your identity here. Nothing else leaves this phone.'}
        </Body>
        <Field label="Your name in this organization" value={displayName} onChangeText={setDisplayName} autoCapitalize="words" maxLength={80} />
        <ErrorText error={error} />
        <Button label={link.kind === 'setup' ? 'Set up and become admin' : link.kind === 'apply' ? 'Submit application' : 'Join'} onPress={confirm} busy={busy} disabled={!displayName.trim()} />
      </Screen>
    );
  }

  return (
    <Screen title="Scan a code or paste a link" onBack={back} about={ABOUT}>
      {scanning
        ? <QrScanner onData={(text) => { setScanning(false); void inspect(text); }} onClose={() => setScanning(false)} />
        : <Button label="Scan a QR code" onPress={() => { handled.current = false; setScanning(true); }} />}
      <Field label="Or paste the link you were sent" value={raw} onChangeText={setRaw} autoCapitalize="none" autoCorrect={false} placeholder="coactos://…" />
      <ErrorText error={error} />
      {done ? <Card><Body style={{ fontWeight: '600' }}>{done}</Body></Card> : null}
      <Button label="Continue" kind="secondary" onPress={() => void inspect(raw)} disabled={!raw.trim()} />
    </Screen>
  );
}
