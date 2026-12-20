/**
 * QR scanner for the device shell (Capacitor WebView).
 *
 * On a native device the WebView's own `getUserMedia` feed is unreliable on iOS —
 * it delivers the first frame and then freezes, so a continuous, multi-frame
 * exchange reads "1 of N" and stops. The native camera does not freeze (and it
 * autofocuses), so inside the Capacitor shell we scan with the native
 * `@capacitor-mlkit/barcode-scanning` plugin: its `startScan` shows the camera
 * behind the WebView and fires `barcodesScanned` for every frame. In a plain
 * browser (expo web), where the plugin has no native side, we keep the
 * getUserMedia + jsQR path.
 */
import { useEffect, useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Capacitor } from '@capacitor/core';
import { BarcodeScanner, BarcodeFormat, LensFacing } from '@capacitor-mlkit/barcode-scanning';
import jsQR from 'jsqr';
import { Body, Button } from './ui';

const isNative = () => typeof Capacitor !== 'undefined' && Capacitor.isNativePlatform();

function bytesToString(bytes?: number[]): string | undefined {
  if (!bytes || bytes.length === 0) return undefined;
  try { return new TextDecoder().decode(Uint8Array.from(bytes)); } catch { return undefined; }
}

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

/**
 * While the native camera runs behind the WebView we hide the (opaque) app and
 * show only the scanner overlay. `visibility` is inherited but overridable, so a
 * hidden body with a `visibility: visible` overlay lets the camera show through
 * everywhere except the overlay itself.
 */
let stylesInjected = false;
function ensureStyles() {
  if (stylesInjected || typeof document === 'undefined') return;
  stylesInjected = true;
  const css = [
    'body.coactos-scanner-active{visibility:hidden !important}',
    'body.coactos-scanner-active .coactos-scanner-overlay{visibility:visible !important}',
    '.coactos-scanner-overlay{position:fixed !important;top:0;left:0;right:0;bottom:0;display:flex;flex-direction:column;align-items:center;justify-content:center;padding:24px;background:rgba(8,14,22,0.55);z-index:9999}',
  ].join('\n');
  const style = document.createElement('style');
  style.textContent = css;
  (document.head || document.documentElement).appendChild(style);
}

export function QrScanner({ onData, onClose, continuous = false, message }: {
  onData: (text: string) => void;
  onClose: () => void;
  continuous?: boolean;
  message?: string;
}) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const onDataRef = useRef(onData);
  onDataRef.current = onData;
  const continuousRef = useRef(continuous);
  continuousRef.current = continuous;
  const lastFiredRef = useRef<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const native = isNative();

  useEffect(() => {
    let cancelled = false;

    // Native — ML Kit (Android) / AVFoundation (iOS) running behind the WebView.
    if (native) {
      ensureStyles();
      const host = hostRef.current;
      let handle: { remove: () => Promise<void> } | null = null;
      let errHandle: { remove: () => Promise<void> } | null = null;
      const teardown = async () => {
        document.body.classList.remove('coactos-scanner-active');
        host?.classList.remove('coactos-scanner-overlay');
        if (handle) await handle.remove();
        if (errHandle) await errHandle.remove();
        await BarcodeScanner.stopScan();
      };

      void (async () => {
        try {
          const sup = await BarcodeScanner.isSupported();
          if (!sup.supported) { setError('This device has no camera CoActOS can use. Paste the link below instead.'); return; }
          const perm = await BarcodeScanner.requestPermissions();
          if (perm.camera !== 'granted' && perm.camera !== 'limited') {
            setError('CoActOS is not allowed to use the camera. Allow Camera for CoActOS in Settings and tap Scan again — or paste the link below instead.');
            return;
          }
          if (cancelled) return;
          handle = await BarcodeScanner.addListener('barcodesScanned', (event) => {
            if (cancelled) return;
            for (const b of event.barcodes) {
              const text = b.displayValue ?? b.rawValue ?? bytesToString(b.bytes);
              if (!text) continue;
              if (!continuousRef.current) {
                void teardown();
                onDataRef.current(text);
                return;
              }
              // Multi-frame exchange: report each newly-seen frame once; re-reads of
              // the frame still in view are ignored until a different one appears.
              if (text !== lastFiredRef.current) {
                lastFiredRef.current = text;
                onDataRef.current(text);
              }
            }
          });
          errHandle = await BarcodeScanner.addListener('scanError', (e) => {
            if (!cancelled && e?.message) setError(e.message);
          });
          host?.classList.add('coactos-scanner-overlay');
          document.body.classList.add('coactos-scanner-active');
          await BarcodeScanner.startScan({ formats: [BarcodeFormat.QrCode], lensFacing: LensFacing.Back });
        } catch (e) {
          setError(cameraProblem(e));
        }
      })();

      return () => {
        cancelled = true;
        void teardown();
        void BarcodeScanner.removeAllListeners();
      };
    }

    // Browser fallback: getUserMedia + jsQR (unchanged behaviour for single codes).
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
      if (now - lastRun < 120) return;
      lastRun = now;
      if (video.videoWidth > 0 && video.videoHeight > 0) {
        const scale = Math.min(1, 960 / video.videoWidth);
        canvas.width = Math.round(video.videoWidth * scale);
        canvas.height = Math.round(video.videoHeight * scale);
        ctx?.drawImage(video, 0, 0, canvas.width, canvas.height);
        const imageData = ctx?.getImageData(0, 0, canvas.width, canvas.height);
        if (imageData) {
          const code = jsQR(imageData.data, imageData.width, imageData.height);
          if (code?.data) {
            if (!continuousRef.current) { cancelled = true; cleanup(); onDataRef.current(code.data); return; }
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
        const host = hostRef.current;
        if (!cancelled && host && video.parentNode !== host) host.appendChild(video);
        await video.play();
        tick();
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
  }, [native]);

  // Native: the camera fills the screen behind the hidden app; the overlay shows a
  // scan frame and a way out.
  if (native) {
    return (
      <View ref={hostRef as never} style={styles.overlay}>
        <View style={styles.scanFrame} />
        <Text style={styles.hint}>{message ?? 'Point the camera at the QR code and hold still…'}</Text>
        {error ? <Text style={styles.err}>{error}</Text> : null}
        <Button label="Cancel" kind="secondary" onPress={onClose} />
      </View>
    );
  }

  return (
    <View style={styles.wrap}>
      <View ref={hostRef as never} style={styles.preview} />
      {error ? <Body muted>{error}</Body> : <Body muted>{message ?? 'Point the camera at the QR code…'}</Body>}
      <Button label="Cancel" kind="secondary" onPress={onClose} />
    </View>
  );
}

const styles = StyleSheet.create({
  overlay: {}, // layout comes from the injected `.coactos-scanner-overlay` rules
  scanFrame: { width: 220, height: 220, borderWidth: 2, borderColor: '#ffffff', borderRadius: 16, marginBottom: 20 },
  hint: { color: '#ffffff', textAlign: 'center', fontSize: 15, marginBottom: 20 },
  err: { color: '#ffd7d7', textAlign: 'center', fontSize: 13, marginBottom: 12 },
  wrap: { marginBottom: 12 },
  preview: { height: 300, backgroundColor: '#000', borderRadius: 12, overflow: 'hidden', marginBottom: 12 },
});
