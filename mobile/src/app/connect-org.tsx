/**
 * Connect to an organization (Profile → Connect to an organization).
 *
 * Set up a new organization (you become its founding admin), join one you were invited to, or
 * sign in to an organization you already belong to — all on the app's normal screen: the icon
 * bar at the top with Profile highlighted, and this header beneath it.
 */
import { useEffect, useState } from 'react';
import { View } from 'react-native';
import { useRouter } from 'expo-router';
import { Body, Button, Card, ErrorText, Field } from '../ui';
import { TabScreen } from '../tabs';
import { QrScanner } from '../qr-scanner';
import { shellClient, instances } from '../shell-client';
import { orgParam } from '../session';
import { profile } from '../profile';

export default function ConnectOrg() {
  const router = useRouter();
  const [display, setDisplay] = useState('You');

  const [url, setUrl] = useState('');
  const [connecting, setConnecting] = useState(false);
  const [connectErr, setConnectErr] = useState<string | null>(null);

  const [link, setLink] = useState('');
  const [preview, setPreview] = useState<{ kind: 'setup' | 'join' | 'apply'; instance: string; orgName: string } | null>(null);
  const [submitted, setSubmitted] = useState<string | null>(null);
  const [linkBusy, setLinkBusy] = useState(false);
  const [linkErr, setLinkErr] = useState<string | null>(null);
  const [scanning, setScanning] = useState(false);

  useEffect(() => {
    void profile.identity().then((m) => { if (m?.name) setDisplay(m.name); }).catch(() => { /* keep the default */ });
  }, []);

  const connect = async () => {
    setConnecting(true); setConnectErr(null);
    try {
      const c = shellClient();
      let base = url.trim().replace(/\/*$/, '');
      try { const u = new URL(base); if (u.pathname && u.pathname !== '/') base = u.origin; } catch { /* keep as typed */ }
      const token = await c.accessToken(base);
      const me = await c.client(base).me(token);
      instances.save({ url: base, orgName: me.org.name, role: me.isOrgAdmin ? 'founding_admin' : 'member', vtnDid: me.org.vtnDid ?? null });
      router.replace(`/org/${orgParam(base)}`);
    } catch (e) { setConnectErr((e as Error).message); }
    finally { setConnecting(false); }
  };

  const previewLinkFor = async (value: string) => {
    setLinkBusy(true); setLinkErr(null); setPreview(null);
    try { setPreview(await shellClient().linkPreview(value)); }
    catch (e) { setLinkErr((e as Error).message); }
    finally { setLinkBusy(false); }
  };
  const previewLink = () => previewLinkFor(link.trim());

  const confirmLink = async () => {
    if (!preview) return;
    setLinkBusy(true); setLinkErr(null);
    try {
      if (preview.kind === 'apply') {
        const applied = await shellClient().applyToJoin(link, display);
        setSubmitted(`Your application to ${applied.orgName} was sent. Its admins will review it and may ask to meet before they decide.`);
        setPreview(null); setLink('');
      } else {
        const out = await shellClient().useLink(link, display);
        instances.save({ url: out.instance, orgName: out.orgName, role: out.role, vtnDid: out.vtnDid ?? null });
        router.replace(`/org/${orgParam(out.instance)}`);
      }
    } catch (e) { setLinkErr((e as Error).message); }
    finally { setLinkBusy(false); }
  };

  return (
    <TabScreen active="profile" title="Connect to an organization">
      <Body muted>
        Set up a new organization (you become its founding admin), join one you were invited to, or sign in to an
        organization you already belong to.
      </Body>

      <Body muted>Scan a QR code from an organization’s setup page or an invitation — or paste the link below.</Body>
      {scanning
        ? <QrScanner onData={(text) => { setScanning(false); setLink(text); void previewLinkFor(text); }} onClose={() => setScanning(false)} />
        : <Button label="Scan a QR code" onPress={() => { setScanning(true); setLink(''); setLinkErr(null); setPreview(null); }} />}

      {!scanning && preview ? (
        <Card>
          <Body>{preview.orgName}</Body>
          <Body muted>
            You will {preview.kind === 'setup' ? 'set up this organization as its founding admin' : preview.kind === 'apply' ? 'apply to join this organization' : 'join this organization as a member'}, as {display}.
          </Body>
        </Card>
      ) : null}

      {submitted ? <Card><Body>{submitted}</Body></Card> : null}

      {!scanning ? (
        <>
          <View style={{ height: 14 }} />
          <Field label="Setup or invite link (coactos://…)" value={link} onChangeText={(v) => { setLink(v); setPreview(null); setLinkErr(null); }} autoCapitalize="none" autoCorrect={false} placeholder="coactos://join?…" />
          <ErrorText error={linkErr} />
          {preview
            ? <Button label={preview.kind === 'setup' ? 'Set up organization' : preview.kind === 'apply' ? 'Submit application' : 'Join organization'} onPress={confirmLink} busy={linkBusy} />
            : <Button label="Continue" onPress={previewLink} busy={linkBusy} disabled={!link.trim()} />}
        </>
      ) : null}

      <Body muted style={{ marginTop: 12 }}>Already a member? Sign in at its instance URL and its screens open here.</Body>
      <Field label="Organization instance URL" value={url} onChangeText={setUrl} keyboardType="url" autoCapitalize="none" autoCorrect={false} placeholder="https://…" />
      <ErrorText error={connectErr} />
      <Button label="Sign in" onPress={connect} busy={connecting} disabled={!url.trim()} />
    </TabScreen>
  );
}