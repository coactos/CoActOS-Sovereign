/**
 * Web camera QR scanner for the device shell (Capacitor WebView). Uses getUserMedia + jsQR:
 * the shell declares the camera on both platforms (Android's manifest CAMERA permission —
 * Capacitor's WebChromeClient turns that into the real Android dialog — and iOS's
 * NSCameraUsageDescription), so the first scan asks properly instead of being refused.
 * Only rendered inside the shell (shell.tsx) — never in a native Expo build.
 */
import { useEffect, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import jsQR from 'jsqr';
import { Body, Button } from './ui';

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

export function QrScanner({ onData, onClose, continuous = false }: { onData: (text: string) => void; onClose: () => void; continuous?: boolean }) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const onDataRef = useRef(onData);
  onDataRef.current = onData;
  const continuousRef = useRef(continuous);
  continuousRef.current = continuous;
  const lastFiredRef = useRef<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setInterval> | null = null;
    let vfcHandle = 0;
    let stream: MediaStream | null = null;
    const video = document.createElement('video');
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { willReadFrequently: true });

    const cleanup = () => {
      if (timer) clearInterval(timer);
      if (vfcHandle && (video as unknown as { cancelVideoFrameCallback?: (h: number) => void }).cancelVideoFrameCallback) {
        (video as unknown as { cancelVideoFrameCallback: (h: number) => void }).cancelVideoFrameCallback(vfcHandle);
      }
      stream?.getTracks().forEach((t) => t.stop());
      if (hostRef.current && video.parentNode === hostRef.current) hostRef.current.removeChild(video);
    };

    let lastRun = 0;
    const tick = () => {
      if (cancelled) return;
      const now = Date.now();
      if (now - lastRun < 120) return; // decode at most ~8/s; a QR needs far less
      lastRun = now;
      if (video.videoWidth > 0 && video.videoHeight > 0) {
        // Downscale before decoding: the iPad's rear camera is high-resolution, and
        // running jsQR over every full-res frame stalls the animation loop, so only the
        // first frame of a multi-frame exchange ever gets read.
        const scale = Math.min(1, 960 / video.videoWidth);
        canvas.width = Math.round(video.videoWidth * scale);
        canvas.height = Math.round(video.videoHeight * scale);
        ctx?.drawImage(video, 0, 0, canvas.width, canvas.height);
        const imageData = ctx?.getImageData(0, 0, canvas.width, canvas.height);
        if (imageData) {
          const code = jsQR(imageData.data, imageData.width, imageData.height);
          if (code?.data) {
            if (!continuousRef.current) { cancelled = true; cleanup(); onDataRef.current(code.data); return; }
            // Continuous (multi-frame exchanges): keep the camera live and report each
            // new frame. Re-reads of the frame already in view (it fills every animation
            // frame) are ignored until a different one appears.
            if (code.data !== lastFiredRef.current) {
              lastFiredRef.current = code.data;
              onDataRef.current(code.data);
            }
          }
        }
      }
    };

    void (async () => {
      try {
        // Prefer the back camera on a phone, but fall back gracefully: the Mac
        // webcam (and the simulator's FaceTime mapping) is a single front-facing
        // camera, which has no 'environment' (back) device.
        const attempts: MediaStreamConstraints[] = [
          { video: { facingMode: { ideal: 'environment' } } },
          { video: true },
        ];
        let refused: unknown = null;
        for (const constraints of attempts) {
          try { stream = await navigator.mediaDevices.getUserMedia(constraints); break; } catch (e) { refused = e; }
        }
        if (!stream) { setError(cameraProblem(refused)); return; }
        if (cancelled) { stream.getTracks().forEach((t) => t.stop()); return; }
        video.srcObject = stream;
        video.setAttribute('playsinline', '');
        video.setAttribute('muted', '');
        video.style.width = '100%';
        video.style.height = '100%';
        video.style.objectFit = 'cover';
        video.style.borderRadius = '12px';
        // Attach before play(): on iOS a video that starts "playing" before it is in
        // the document can stop delivering fresh frames to the canvas, so only the first
        // QR ever gets decoded.
        const host = hostRef.current;
        if (!cancelled && host && video.parentNode !== host) host.appendChild(video);
        await video.play();
        tick();
        // Decode only when a genuinely new camera frame is presented (iOS delivers
        // frames this way; a timer can keep re-reading a stale frame). Falls back to a
        // timer where the callback is unavailable.
        const v = video as unknown as { requestVideoFrameCallback?: (cb: () => void) => number };
        if (typeof v.requestVideoFrameCallback === 'function') {
          const loop = () => { if (cancelled) return; tick(); vfcHandle = v.requestVideoFrameCallback!(loop); };
          vfcHandle = v.requestVideoFrameCallback!(loop);
        } else {
          timer = setInterval(tick, 180);
        }
      } catch (e) {
        setError(cameraProblem(e));
      }
    })();

    return () => { cancelled = true; cleanup(); };
  }, []);

  return (
    <View style={styles.wrap}>
      <View ref={hostRef as never} style={styles.preview} />
      {error ? <Body muted>{error}</Body> : <Body muted>Point the camera at the QR code…</Body>}
      <Button label="Cancel" kind="secondary" onPress={onClose} />
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { marginBottom: 12 },
  preview: { height: 300, backgroundColor: '#000', borderRadius: 12, overflow: 'hidden', marginBottom: 12 },
});