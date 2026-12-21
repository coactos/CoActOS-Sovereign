/**
 * The iOS native scanner's port: only the iOS shell takes it, and the plugin's refusals are
 * named the way the browser names its own camera errors so the scanner words both paths alike.
 *
 * Why iOS needs a native scanner at all is in `src/native-qr.ts` (WebKit 275527 / 252465: in
 * a WKWebView the camera capture fails and stays failed for the launch — the "Captured 1 of
 * 3" wall). Android's WebView has no such problem, so Android must keep the getUserMedia path.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nativeCameraError, nativeQrPort, usingNativeScanner } from '../src/native-qr.js';

test('only the iOS shell takes the native scanner; Android and the web do not', () => {
  // Capacitor reads the platform from the globals its native bridge injects, the way
  // `test/biometric.test.ts` simulates a device.
  const g = globalThis as { webkit?: unknown; androidBridge?: unknown };
  delete g.webkit;
  delete g.androidBridge;

  assert.equal(nativeQrPort(), null, 'a browser has no native scanner');
  assert.equal(usingNativeScanner(), false);

  g.androidBridge = {};
  try {
    assert.equal(nativeQrPort(), null, 'Android keeps getUserMedia + jsQR');
    assert.equal(usingNativeScanner(), false);
  } finally {
    delete g.androidBridge;
  }

  g.webkit = { messageHandlers: { bridge: {} } };
  try {
    const port = nativeQrPort();
    assert.ok(port, 'the iOS shell must produce a port');
    for (const method of ['start', 'setMessage', 'stop', 'addListener']) {
      assert.equal(typeof port?.[method as keyof typeof port], 'function', `${method} must be on the port`);
    }
    assert.equal(usingNativeScanner(), true);
  } finally {
    delete g.webkit;
  }
});

test('the plugin’s refusals are named like the browser’s camera errors', () => {
  // `cameraProblem()` in qr-scanner.tsx turns these names into the words the person reads.
  assert.equal(nativeCameraError({ code: 'not_allowed', message: 'refused' }).name, 'NotAllowedError');
  assert.equal(nativeCameraError({ code: 'unavailable' }).name, 'NotFoundError');
  assert.equal(nativeCameraError({ code: 'something_else' }).name, 'something_else');
  assert.equal(nativeCameraError(undefined).name, '');
});
