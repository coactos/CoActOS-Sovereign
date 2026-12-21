/**
 * The iOS native QR scanner — `QrScan`, `device-shell/patches/ios-qr-scanner/QrScanPlugin.swift`.
 *
 * Only iOS uses it, and it exists because the WebView's camera cannot do this job there:
 * in a WKWebView (not in Safari) `getUserMedia`'s capture starts, delivers a frame or two,
 * and then fails — the track goes muted and the preview freezes on its last frame (WebKit
 * bug 275527) — and the failure sticks for the rest of the launch, so no number of fresh
 * streams or page reloads recovers it (WebKit bug 252465: `A MediaStreamTrack ended due to
 * a capture failure`, cleared only by a relaunch, a device restart or an iOS update).
 * That is what left the multi-code exchange at "Captured 1 of 3". Android's WebView does
 * not have the bug, so Android and every browser keep `getUserMedia` + jsQR.
 *
 * The native side is a full-screen AVFoundation preview that reports each QR code it
 * reads (`scan`) and carries one line of text JS sets (`setMessage`); this module is the
 * port to it, kept the way `biometric.ts` and `push.ts` keep theirs — the one place that
 * names the plugin, and null wherever the plugin is not there to answer.
 */
import { Capacitor, registerPlugin } from '@capacitor/core';

/** The slice of the `QrScan` plugin the app uses. */
export interface NativeQrPort {
  /** Show the scanner; `message` is the line of text it opens with. */
  start(options: { message: string }): Promise<void>;
  /** Replace that line while the scanner stays up (the ceremony's progress). */
  setMessage(options: { message: string }): Promise<void>;
  /** Take the scanner down. */
  stop(): Promise<void>;
  /** Every QR read, many times a second for a code held in view — callers deduplicate. */
  addListener(event: 'scan', cb: (data: { text?: string }) => void): Promise<{ remove(): Promise<void> }>;
  /** The person pressed the scanner's own Cancel. */
  addListener(event: 'cancel', cb: () => void): Promise<{ remove(): Promise<void> }>;
}

let registered: NativeQrPort | null = null;

/**
 * The native scanner on the iOS shell; null on Android (where the WebView camera works)
 * and in a browser. Registered once — `registerPlugin` keeps one proxy per name.
 */
export function nativeQrPort(): NativeQrPort | null {
  if (Capacitor.getPlatform() !== 'ios') return null;
  registered ??= registerPlugin<NativeQrPort>('QrScan');
  return registered;
}

/** Whether this build scans with the native scanner rather than the WebView camera. */
export function usingNativeScanner(): boolean {
  return nativeQrPort() !== null;
}

/**
 * The plugin's rejections, named the way the browser names its own camera errors, so
 * `cameraProblem()` in `qr-scanner.tsx` words both paths the same way: `not_allowed` is
 * a refusal (the one the person can fix in Settings), `unavailable` means no camera.
 */
export function nativeCameraError(err: unknown): { name: string; message?: string } {
  const { code, message } = (err ?? {}) as { code?: string; message?: string };
  if (code === 'not_allowed') return { name: 'NotAllowedError', message };
  if (code === 'unavailable') return { name: 'NotFoundError', message };
  return { name: code ?? '', message };
}
