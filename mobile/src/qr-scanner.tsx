/**
 * In-app QR scanner. Two cameras behind one component:
 *
 *  - **Android and every browser** — the WebView's own camera: `getUserMedia` gives a live
 *    preview that jsQR reads as it updates. Android asks for manifest `CAMERA` through
 *    Capacitor's `BridgeWebChromeClient.onPermissionRequest` (and `Bridge` sets
 *    `mediaPlaybackRequiresUserGesture=false`); a browser asks for itself.
 *  - **iOS** — the native `QrScan` plugin (`./native-qr.ts`), because the WKWebView's camera
 *    cannot carry a multi-code exchange there: the capture starts, delivers a frame or two
 *    and dies, and stays dead for the launch (WebKit bugs 275527 and 252465 — the details
 *    are in `device-shell/patches/ios-qr-scanner/QrScanPlugin.swift`). Reopening streams cannot
 *    recover it; on the iPhone that is what left the exchange at "Captured 1 of 3".
 *
 * One code held in view is reported many times a second on either path. Reports are
 * deduplicated: a text is reported once per scan session, and the WebView path is also
 * cooled down (COOLDOWN_MS), while in continuous mode the camera stays live and only a
 * new code is reported.
 *
 * The WebView path additionally absorbs ordinary camera life: a stream that stalls (the
 * picture stops changing — a backgrounded tab, a camera handed to another app) is dropped
 * and reopened, and a refused or missing camera is said out loud with a way round it.
 */
import { useEffect, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import jsQR from 'jsqr';
import { nativeCameraError, nativeQrPort, type NativeQrPort } from './native-qr';
import { Body, Button } from './ui';

/** How often the preview is read. Six or seven reads a second is plenty for a QR code. */
const TICK_MS = 150;
/** Decode at this size at most: a phone's rear camera is high-resolution and full-size jsQR falls behind. */
const MAX_SIDE = 960;
/** A picture that has not changed for this long means the camera stream stalled. */
const STALL_MS = 1000;
/** Once a stream has stalled, refresh sooner: every fresh stream costs this much waiting. */
const STALLED_MS = 450;
/** The same code read again (or any two reports) closer together than this is not news. */
const COOLDOWN_MS = 400;

/**
 * Why the camera did not open, in words someone can act on. A refusal is the one case they
 * can fix, so it says where — and every case points at the paste field under the scanner,
 * which is the way through when a camera is not available at all.
 */
function cameraProblem(err: unknown): string {
  const name = (err as { name?: string })?.name ?? '';
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return 'CoActOS is not allowed to use the camera. Allow Camera for CoActOS in the phone’s Settings (Apps → CoActOS → Permissions) and tap Scan again — or paste the link below instead.';
  }
  if (name === 'NotFoundError' || name === 'OverconstrainedError') {
    return 'This device has no camera CoActOS can use. Paste the link below instead.';
  }
  if (name === 'NotReadableError') {
    return 'Another app is using the camera. Close it and tap Scan again — or paste the link below instead.';
  }
  return `The camera could not be opened${name ? ` (${name})` : ''}. Paste the link below instead.`;
}

/** A refusal or a missing camera will not fix itself by reopening; anything else may. */
function isFatal(err: unknown): boolean {
  const name = (err as { name?: string })?.name ?? '';
  return name === 'NotAllowedError' || name === 'SecurityError' || name === 'NotFoundError' || name === 'OverconstrainedError';
}

/**
 * FNV-1a over a stride of the frame. A live camera changes it on every read (sensor noise
 * alone is enough); a frozen or failed capture repeats the last frame byte for byte.
 */
function fingerprint(data: Uint8ClampedArray): number {
  let h = 2166136261;
  for (let i = 0; i < data.length; i += 61) h = Math.imul(h ^ data[i], 16777619);
  return h >>> 0;
}

function CameraQrScanner({ onData, onClose, continuous = false, message }: {
  onData: (text: string) => void | Promise<void>;
  onClose: () => void;
  continuous?: boolean;
  /** What to tell the person while the camera is live (the ceremony's progress, if any). */
  message?: string;
}) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const onDataRef = useRef(onData);
  onDataRef.current = onData;
  const continuousRef = useRef(continuous);
  continuousRef.current = continuous;
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let stream: MediaStream | null = null;
    /** A stream is being requested right now; the watchdog waits instead of racing it. */
    let opening = false;
    /** How long an unchanged picture means "stalled": long, until this device has stalled once. */
    let stallMs = STALL_MS;
    let lastPrint = -1;
    let lastChangeAt = Date.now();
    let lastReportAt = 0;
    /** Codes reported in this scan session: a frame that cycles back around is not new again. */
    const handled = new Set<string>();

    const video = document.createElement('video');
    video.setAttribute('playsinline', '');
    video.setAttribute('muted', '');
    video.muted = true;
    video.style.width = '100%';
    video.style.height = '100%';
    video.style.objectFit = 'cover';
    video.style.borderRadius = '12px';
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { willReadFrequently: true });

    const stop = () => {
      cancelled = true;
      if (timer !== null) clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
      stream?.getTracks().forEach((t) => t.stop());
      stream = null;
      if (video.parentNode) video.parentNode.removeChild(video);
    };

    /** Ask for a camera stream and put it in the preview. `initial` failures are reported. */
    const openStream = async (initial: boolean) => {
      if (cancelled || opening) return;
      opening = true;
      try {
        // Prefer the back camera on a phone, but fall back gracefully: the Mac
        // webcam (and the simulator's FaceTime mapping) is a single front-facing
        // camera, which has no 'environment' (back) device.
        const attempts: MediaStreamConstraints[] = [
          { video: { facingMode: { ideal: 'environment' } } },
          { video: true },
        ];
        let refused: unknown = null;
        let fresh: MediaStream | null = null;
        for (const constraints of attempts) {
          try { fresh = await navigator.mediaDevices.getUserMedia(constraints); break; } catch (e) { refused = e; }
        }
        if (!fresh) {
          // A refresh that fails for a passing reason is retried by the watchdog; a
          // refusal or a missing camera is the end of the line, and is said out loud.
          if (initial || isFatal(refused)) { setError(cameraProblem(refused)); stop(); }
          return;
        }
        if (cancelled) { fresh.getTracks().forEach((t) => t.stop()); return; }
        stream = fresh;
        // A muted or ended track (a capture that failed, or the camera taken by another
        // app) is treated as stalled, so the next tick opens a fresh stream at once.
        for (const track of fresh.getTracks()) {
          track.onmute = () => { lastChangeAt = 0; };
          track.onended = () => { lastChangeAt = 0; };
        }
        video.srcObject = fresh;
        const host = hostRef.current;
        // Attach before playing: iOS only renders a video element that is in the document.
        if (host && video.parentNode !== host) host.appendChild(video);
        await video.play();
        lastPrint = -1;
        lastChangeAt = Date.now();
      } catch (e) {
        if (!cancelled && (initial || isFatal(e))) { setError(cameraProblem(e)); stop(); }
      } finally {
        opening = false;
      }
    };

    /** The stream stopped delivering pictures: drop it and open a fresh one. */
    const refreshStream = () => {
      if (cancelled || opening) return;
      stallMs = STALLED_MS; // this device's streams do stall — recover promptly from here on
      stream?.getTracks().forEach((t) => t.stop());
      stream = null;
      lastPrint = -1;
      lastChangeAt = Date.now();
      void openStream(false);
    };

    /** Back from the background (or a permission dialog): start clean rather than trust the track. */
    const onVisible = () => { if (document.visibilityState === 'visible') refreshStream(); };
    document.addEventListener('visibilitychange', onVisible);

    const tick = () => {
      if (cancelled) return;
      const now = Date.now();
      if (!ctx || video.readyState < 2 || video.videoWidth <= 0) {
        // No picture yet — or the capture never started, which is a stall too.
        if (now - lastChangeAt >= stallMs) refreshStream();
        return;
      }
      // Downscale before decoding: a phone's rear camera is high-resolution, and running
      // jsQR over a full-res frame is slow enough to fall behind cycling codes.
      const scale = Math.min(1, MAX_SIDE / Math.max(video.videoWidth, video.videoHeight));
      canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
      canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      const image = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const print = fingerprint(image.data);
      if (print === lastPrint) {
        // Same picture as last read: jsQR would only repeat itself. Keep watching for a
        // change, and treat a long unchanged picture as a stalled stream.
        if (now - lastChangeAt >= stallMs) refreshStream();
        return;
      }
      lastPrint = print;
      lastChangeAt = now;
      const code = jsQR(image.data, image.width, image.height);
      if (!code?.data) return;
      // A code held in view decodes on every read. Report each text once per scan session,
      // and never two reports within the cooldown.
      if (handled.has(code.data) || now - lastReportAt < COOLDOWN_MS) return;
      handled.add(code.data);
      lastReportAt = now;
      if (continuousRef.current) { onDataRef.current(code.data); return; }
      stop();
      onDataRef.current(code.data);
    };

    const loop = () => {
      tick();
      if (!cancelled) timer = setTimeout(loop, TICK_MS);
    };
    void openStream(true).then(() => { if (!cancelled) loop(); });

    return stop;
  }, [attempt]);

  return (
    <View style={styles.wrap}>
      {error ? null : <View ref={hostRef as never} style={styles.preview} />}
      {error ? (
        <>
          <Body muted>{error}</Body>
          <Button label="Try again" onPress={() => { setError(null); setAttempt((a) => a + 1); }} />
        </>
      ) : (
        <Body muted>{message ?? 'Point the camera at the QR code…'}</Body>
      )}
      <Button label="Cancel" kind="secondary" onPress={onClose} />
    </View>
  );
}

/**
 * The scanner the screens render: the native one on iOS, the WebView camera everywhere
 * else. Both take the same `onData`; the native one awaits it, so a caller that needs
 * the ceremony to have moved before the next code is read can return a promise.
 */
export function QrScanner(props: {
  onData: (text: string) => void | Promise<void>;
  onClose: () => void;
  continuous?: boolean;
  /** What to tell the person while the camera is live (the ceremony's progress, if any). */
  message?: string;
}) {
  const port = nativeQrPort();
  return port ? <NativeQrScanner port={port} {...props} /> : <CameraQrScanner {...props} />;
}

/**
 * iOS: the `QrScan` overlay is the whole camera UI, so this only drives it — the text to
 * show, the codes to hand on, and the way out when the camera cannot open (a refusal or a
 * device with no camera, worded as the WebView path words them). While the overlay is up
 * it covers this; what is rendered here shows when the overlay closes or never opened.
 */
function NativeQrScanner({ port, onData, onClose, continuous = false, message }: {
  port: NativeQrPort;
  onData: (text: string) => void | Promise<void>;
  onClose: () => void;
  continuous?: boolean;
  message?: string;
}) {
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const onDataRef = useRef(onData);
  onDataRef.current = onData;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const continuousRef = useRef(continuous);
  continuousRef.current = continuous;
  const messageRef = useRef(message);
  messageRef.current = message;

  useEffect(() => {
    let cancelled = false;
    let listeners: Array<{ remove(): Promise<void> }> = [];
    /** Codes reported in this scan session: a code held in view is read many times a second. */
    const handled = new Set<string>();

    void (async () => {
      try {
        listeners = [
          await port.addListener('scan', (ev) => {
            const text = (ev?.text ?? '').trim();
            if (!text || handled.has(text)) return;
            handled.add(text);
            // Outside continuous mode one code is the whole job: take the overlay down
            // before handing the text over, so the caller's screen is back at once.
            if (!continuousRef.current) void port.stop().catch(() => {});
            void onDataRef.current(text);
          }),
          await port.addListener('cancel', () => { onCloseRef.current(); }),
        ];
        if (cancelled) return;
        await port.start({ message: messageRef.current ?? '' });
      } catch (e) {
        if (!cancelled) setError(cameraProblem(nativeCameraError(e)));
      }
    })();

    return () => {
      cancelled = true;
      listeners.forEach((l) => void l.remove().catch(() => {}));
      void port.stop().catch(() => {});
    };
  }, [port, attempt]);

  // The one line on the overlay follows the message prop: the ceremony's progress
  // ("Captured 1 of 3 — keep holding still…") stays in sight while the camera is up.
  useEffect(() => {
    if (!error) void port.setMessage({ message: message ?? '' }).catch(() => {});
  }, [port, message, error]);

  return (
    <View style={styles.wrap}>
      {error ? (
        <>
          <Body muted>{error}</Body>
          <Button label="Try again" onPress={() => { setError(null); setAttempt((a) => a + 1); }} />
        </>
      ) : (
        <Body muted>{message ?? 'Point the camera at the QR code…'}</Body>
      )}
      <Button label="Cancel" kind="secondary" onPress={onClose} />
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { marginBottom: 12 },
  preview: { height: 300, backgroundColor: '#000', borderRadius: 12, overflow: 'hidden', marginBottom: 12 },
});