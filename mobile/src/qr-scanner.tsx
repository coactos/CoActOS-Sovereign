/**
 * Web camera QR scanner for the device shell (Capacitor WKWebView). Uses
 * getUserMedia + jsQR; Capacitor's iOS WebView grants the media-capture
 * permission, and the app declares NSCameraUsageDescription. Only rendered
 * inside the shell (shell.tsx) — never in a native Expo build.
 */
import { useEffect, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import jsQR from 'jsqr';
import { Body, Button } from './ui';

export function QrScanner({ onData, onClose }: { onData: (text: string) => void; onClose: () => void }) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const onDataRef = useRef(onData);
  onDataRef.current = onData;
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    let raf = 0;
    let stream: MediaStream | null = null;
    const video = document.createElement('video');
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { willReadFrequently: true });

    const cleanup = () => {
      cancelAnimationFrame(raf);
      stream?.getTracks().forEach((t) => t.stop());
      if (hostRef.current && video.parentNode === hostRef.current) hostRef.current.removeChild(video);
    };

    const tick = () => {
      if (cancelled) return;
      if (video.videoWidth > 0 && video.videoHeight > 0) {
        canvas.width = video.videoWidth;
        canvas.height = video.videoHeight;
        ctx?.drawImage(video, 0, 0, canvas.width, canvas.height);
        const imageData = ctx?.getImageData(0, 0, canvas.width, canvas.height);
        if (imageData) {
          const code = jsQR(imageData.data, imageData.width, imageData.height);
          if (code?.data) { cancelled = true; cleanup(); onDataRef.current(code.data); return; }
        }
      }
      raf = requestAnimationFrame(tick);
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
        for (const constraints of attempts) {
          try { stream = await navigator.mediaDevices.getUserMedia(constraints); break; } catch { /* try next */ }
        }
        if (!stream) { setError('The camera could not be opened.'); return; }
        if (cancelled) { stream.getTracks().forEach((t) => t.stop()); return; }
        video.srcObject = stream;
        video.setAttribute('playsinline', '');
        video.setAttribute('muted', '');
        video.style.width = '100%';
        video.style.height = '100%';
        video.style.objectFit = 'cover';
        video.style.borderRadius = '12px';
        await video.play();
        const host = hostRef.current;
        if (!cancelled && host && video.parentNode !== host) host.appendChild(video);
        tick();
      } catch (e) {
        setError((e as Error).message ?? 'The camera could not be opened.');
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