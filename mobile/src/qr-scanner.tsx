/**
 * QR scanner for the device shell (Capacitor WebView) and plain browsers.
 *
 * In the shell we photograph the code with the native camera (`@capacitor/camera`
 * — AVFoundation on iOS, the system camera on Android) and decode the photo with
 * jsQR. The WebView's own getUserMedia stream freezes after its first frame on
 * iOS, so it can never read a chunked, multi-code exchange; one photo is one
 * code, and the in-person ceremony re-mounts this component for each frame.
 *
 * A plain browser has no native plugin, so there we keep the single-shot
 * getUserMedia path (a fresh stream per scan, stopped as soon as a code decodes).
 */
import { useEffect, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { Capacitor } from '@capacitor/core';
import { Camera, CameraResultType, CameraSource } from '@capacitor/camera';
import jsQR from 'jsqr';
import { Body, Button } from './ui';

/**
 * Why the camera did not open, in words someone can act on. A refusal is the one
 * case they can fix, so it says where.
 */
function cameraProblem(err: unknown): string {
  const name = (err as { name?: string })?.name ?? '';
  const msg = (err as { message?: string })?.message ?? '';
  const all = `${name} ${msg}`;
  if (/NotAllowedError|SecurityError|denied|permission|not allowed|camera access/i.test(all)) {
    return 'CoActOS is not allowed to use the camera. Allow Camera for CoActOS in the phone’s Settings, then tap “Try again”.';
  }
  if (/NotFoundError|OverconstrainedError|simulator|no camera|not available|unsupported/i.test(all)) {
    return 'This device has no camera CoActOS can use. Use a phone to scan.';
  }
  if (/NotReadableError|another app|in use/i.test(all)) {
    return 'Another app is using the camera. Close it, then tap “Try again”.';
  }
  return `The camera could not be opened${name || msg ? ` (${name || msg})` : ''}. Tap “Try again”.`;
}

/** Decode QR data from a bitmap source: a photo (native) or a video frame (web). */
function decode(source: CanvasImageSource, width: number, height: number, maxSide: number): string | null {
  const scale = Math.min(1, maxSide / Math.max(width, height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
  const image = ctx.getImageData(0, 0, canvas.width, canvas.height);
  // attemptBoth also reads a code whose screen is photographed inverted (dark mode).
  return jsQR(image.data, image.width, image.height, { inversionAttempts: 'attemptBoth' })?.data ?? null;
}

/** jsQR over a photo the native camera just returned. */
async function decodePhoto(base64?: string): Promise<string | null> {
  if (!base64) return null;
  const img = new Image();
  img.src = `data:image/jpeg;base64,${base64}`;
  await new Promise<void>((resolve, reject) => {
    img.onload = () => resolve();
    img.onerror = () => reject(new Error('The photo could not be read. Tap “Try again”.'));
  });
  return decode(img, img.width, img.height, 1280);
}

export function QrScanner({ onData, onClose, message }: {
  onData: (text: string) => void;
  onClose: () => void;
  message?: string;
}) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const onDataRef = useRef(onData);
  onDataRef.current = onData;
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const native = Capacitor.isNativePlatform();

  useEffect(() => {
    let cancelled = false;
    /** Report a decoded code exactly once for this attempt. */
    const finish = (text: string) => {
      if (cancelled) return;
      cancelled = true;
      onDataRef.current(text);
    };

    if (native) {
      void (async () => {
        try {
          // No separate requestPermissions(): the plugin asks for the camera itself
          // when the picker opens (iOS showCamera → AVCaptureDevice.requestAccess,
          // Android openCamera → checkCameraPermissions) and reports a refusal as
          // "User denied access to camera". Asking up front also pulled in the
          // Photos prompt, which this flow does not need.
          const photo = await Camera.getPhoto({
            resultType: CameraResultType.Base64,
            source: CameraSource.Camera,
            quality: 100,
            width: 1600,
            correctOrientation: true,
          });
          if (cancelled) return;
          const text = await decodePhoto(photo.base64String);
          if (cancelled) return;
          if (text) finish(text);
          else setError('No QR code was found in that photo. Fill the frame with their code, hold steady, and tap “Try again”.');
        } catch (e) {
          if (cancelled) return;
          const msg = (e as { message?: string })?.message ?? '';
          if (/cancel/i.test(msg)) setError('Photo cancelled. Tap “Try again” when you are ready.');
          else if (/could not be read/i.test(msg)) setError(msg);
          else setError(cameraProblem(e));
        }
      })();
      return () => { cancelled = true; };
    }

    // ── Plain browser: one fresh getUserMedia stream per scan ──
    let timer: ReturnType<typeof setInterval> | null = null;
    let stream: MediaStream | null = null;
    const video = document.createElement('video');

    const cleanup = () => {
      if (timer) clearInterval(timer);
      stream?.getTracks().forEach((t) => t.stop());
      if (hostRef.current && video.parentNode === hostRef.current) hostRef.current.removeChild(video);
    };

    const tick = () => {
      if (cancelled || video.videoWidth <= 0 || video.videoHeight <= 0) return;
      const text = decode(video, video.videoWidth, video.videoHeight, 960);
      if (text) { finish(text); cleanup(); }
    };

    void (async () => {
      try {
        const attempts: MediaStreamConstraints[] = [
          { video: { facingMode: { ideal: 'environment' } } },
          { video: true },
        ];
        let refused: unknown = null;
        for (const constraints of attempts) {
          try { stream = await navigator.mediaDevices.getUserMedia(constraints); break; } catch (e) { refused = e; }
        }
        if (!stream) { if (!cancelled) setError(cameraProblem(refused)); return; }
        if (cancelled) { cleanup(); return; }
        video.srcObject = stream;
        video.setAttribute('playsinline', '');
        video.setAttribute('muted', '');
        video.style.width = '100%';
        video.style.height = '100%';
        video.style.objectFit = 'cover';
        video.style.borderRadius = '12px';
        const host = hostRef.current;
        if (host && video.parentNode !== host) host.appendChild(video);
        await video.play();
        // Let a freshly acquired stream push a live frame before decoding: on iOS a
        // new stream can briefly surface a stale frame and re-read a previous code.
        await new Promise((r) => setTimeout(r, 700));
        if (cancelled) return;
        tick();
        timer = setInterval(tick, 120);
      } catch (e) {
        if (!cancelled) setError(cameraProblem(e));
      }
    })();

    return () => { cancelled = true; cleanup(); };
  }, [attempt, native]);

  return (
    <View style={styles.wrap}>
      {native ? null : <View ref={hostRef as never} style={styles.preview} />}
      {error ? (
        <>
          <Body muted>{error}</Body>
          <Button label="Try again" onPress={() => { setError(null); setAttempt((a) => a + 1); }} />
        </>
      ) : (
        <Body muted>{message ?? (native ? 'The camera will open — point it at the QR code and take a photo.' : 'Point the camera at the QR code…')}</Body>
      )}
      <Button label="Cancel" kind="secondary" onPress={onClose} />
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { marginBottom: 12 },
  preview: { height: 300, backgroundColor: '#000', borderRadius: 12, overflow: 'hidden', marginBottom: 12 },
});
