/**
 * A single, discrete QR scan for the device shell (Capacitor WebView) and plain
 * browsers.
 *
 * iOS delivers the first frame of a *fresh* getUserMedia stream reliably, but it
 * freezes a stream that is kept running — which is why the join/org scan works
 * while a long-lived, continuous multi-frame scan stops at "1 of N". So this
 * component always does exactly one scan: acquire the camera, decode one code,
 * stop. The in-person ceremony re-mounts it for each frame of a chunked exchange.
 */
import { useEffect, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import jsQR from 'jsqr';
import { Body, Button } from './ui';

/**
 * Why the camera did not open, in words someone can act on. A refusal is the one
 * case they can fix, so it says where — and every case points at the paste field,
 * which is the way through when a camera is not available at all.
 */
function cameraProblem(err: unknown): string {
  const name = (err as { name?: string })?.name ?? '';
  const msg = (err as { message?: string })?.message ?? '';
  if (name === 'NotAllowedError' || name === 'SecurityError' || /denied|permission|camera access/i.test(msg)) {
    return 'CoActOS is not allowed to use the camera. Allow Camera for CoActOS in the phone’s Settings and tap Scan again — or paste the link below instead.';
  }
  if (name === 'NotFoundError' || name === 'OverconstrainedError' || /no camera|unsupported/i.test(msg)) {
    return 'This device has no camera CoActOS can use. Paste the link below instead.';
  }
  if (name === 'NotReadableError' || /another app|in use/i.test(msg)) {
    return 'Another app is using the camera. Close it and tap Scan again — or paste the link below instead.';
  }
  return `The camera could not be opened${name || msg ? ` (${name || msg})` : ''}. Paste the link below instead.`;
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

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setInterval> | null = null;
    let stream: MediaStream | null = null;
    const video = document.createElement('video');
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { willReadFrequently: true });

    const cleanup = () => {
      if (timer) clearInterval(timer);
      stream?.getTracks().forEach((t) => t.stop());
      if (hostRef.current && video.parentNode === hostRef.current) hostRef.current.removeChild(video);
    };

    const tick = () => {
      if (cancelled || video.videoWidth <= 0 || video.videoHeight <= 0) return;
      const scale = Math.min(1, 960 / video.videoWidth);
      canvas.width = Math.round(video.videoWidth * scale);
      canvas.height = Math.round(video.videoHeight * scale);
      ctx?.drawImage(video, 0, 0, canvas.width, canvas.height);
      const imageData = ctx?.getImageData(0, 0, canvas.width, canvas.height);
      if (!imageData) return;
      const code = jsQR(imageData.data, imageData.width, imageData.height);
      if (code?.data) {
        cancelled = true;
        cleanup();
        onDataRef.current(code.data);
      }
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
        if (!stream) { setError(cameraProblem(refused)); return; }
        if (cancelled) { cleanup(); return; }
        video.srcObject = stream;
        video.setAttribute('playsinline', '');
        video.setAttribute('muted', '');
        video.style.width = '100%';
        video.style.height = '100%';
        video.style.objectFit = 'cover';
        video.style.borderRadius = '12px';
        const host = hostRef.current;
        if (!cancelled && host && video.parentNode !== host) host.appendChild(video);
        await video.play();
        // Let a freshly (re)acquired stream push a live frame before decoding: on
        // iOS a new stream can briefly surface a stale frame and re-decode the
        // previous code. A short settle avoids the "same code over and over" case.
        await new Promise((r) => setTimeout(r, 700));
        if (cancelled) return;
        tick();
        timer = setInterval(tick, 120);
      } catch (e) {
        setError(cameraProblem(e));
      }
    })();

    return () => { cancelled = true; cleanup(); };
  }, []);

  return (
    <View style={styles.wrap}>
      <View ref={hostRef as never} style={styles.preview} />
      {error ? <Body muted>{error}</Body> : <Body muted>{message ?? 'Point the camera at the QR code…'}</Body>}
      <Button label="Cancel" kind="secondary" onPress={onClose} />
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { marginBottom: 12 },
  preview: { height: 300, backgroundColor: '#000', borderRadius: 12, overflow: 'hidden', marginBottom: 12 },
});
