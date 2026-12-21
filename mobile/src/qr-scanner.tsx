/**
 * QR scanner for the device shell (Capacitor WebView) and plain browsers.
 *
 * The WebView's raw getUserMedia camera delivers one frame and then freezes on iOS,
 * so a continuous multi-frame exchange can only ever read a single code. Instead we
 * capture a real photo with the native camera (`@capacitor/camera`, the official
 * plugin — AVFoundation on iOS, the same mechanism as the already-working push
 * plugin) and decode it with jsQR. One call is one photo; the in-person ceremony
 * re-mounts this component for each frame of a chunked exchange.
 */
import { useEffect, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { Camera, CameraResultType, CameraSource } from '@capacitor/camera';
import jsQR from 'jsqr';
import { Body, Button } from './ui';

function cameraProblem(err: unknown): string {
  const name = (err as { name?: string })?.name ?? '';
  const msg = (err as { message?: string })?.message ?? '';
  if (/denied|permission|not allowed|camera access/i.test(name + ' ' + msg)) {
    return 'CoActOS is not allowed to use the camera. Allow Camera for CoActOS in the phone’s Settings and tap Scan again.';
  }
  if (/no camera|unsupported|cannot/i.test(msg)) {
    return 'This camera is not available right now. Tap "Try again" and hold still.';
  }
  return `Could not take a photo${name || msg ? ` (${name || msg})` : ''}. Tap "Try again".`;
}

async function decodePhoto(base64?: string): Promise<string | null> {
  if (!base64) return null;
  const img = new Image();
  img.src = `data:image/jpeg;base64,${base64}`;
  await new Promise<void>((resolve, reject) => {
    img.onload = () => resolve();
    img.onerror = () => reject(new Error('failed to load photo'));
  });
  const scale = Math.min(1, 1280 / img.width);
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(img.width * scale));
  canvas.height = Math.max(1, Math.round(img.height * scale));
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const code = jsQR(imageData.data, imageData.width, imageData.height);
  return code?.data ?? null;
}

export function QrScanner({ onData, onClose, message }: {
  onData: (text: string) => void;
  onClose: () => void;
  message?: string;
}) {
  const onDataRef = useRef(onData);
  onDataRef.current = onData;
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const perm = await Camera.requestPermissions();
        if (perm.camera !== 'granted' && (perm.camera as string) !== 'limited') {
          setError('CoActOS is not allowed to use the camera. Allow Camera for CoActOS in Settings and tap Scan again.');
          return;
        }
        if (cancelled) return;
        const photo = await Camera.getPhoto({
          resultType: CameraResultType.Base64,
          source: CameraSource.Camera,
          quality: 100,
          width: 1280,
          correctOrientation: true,
        });
        if (cancelled) return;
        const text = await decodePhoto(photo.base64String);
        if (cancelled) return;
        if (text) {
          onDataRef.current(text);
        } else {
          setError('No QR code found in that photo. Hold the phone still and tap "Try again".');
        }
      } catch (e) {
        if (cancelled) return;
        const msg = (e as { message?: string })?.message ?? '';
        setError(/cancel/i.test(msg) ? 'Capture cancelled.' : cameraProblem(e));
      }
    })();
    return () => { cancelled = true; };
  }, [attempt]);

  return (
    <View style={styles.wrap}>
      {error ? (
        <>
          <Body muted>{error}</Body>
          <Button label="Try again" onPress={() => { setError(null); setAttempt((a) => a + 1); }} />
        </>
      ) : (
        <Body muted>{message ?? 'The camera will open — point it at the QR code and take a photo.'}</Body>
      )}
      <Button label="Cancel" kind="secondary" onPress={onClose} />
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { marginBottom: 12 },
});
