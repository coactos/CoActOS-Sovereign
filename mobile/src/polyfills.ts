// Must be the first import in index.ts: installs Buffer, crypto.getRandomValues,
// crypto.randomUUID and a minimal crypto.subtle before any trust-stack module loads.
import * as ExpoCrypto from 'expo-crypto';
import { installDevicePolyfills } from '@coactos/vta-core/device-polyfills';

export const installedPolyfills = installDevicePolyfills({
  getRandomValues: ExpoCrypto.getRandomValues as never,
  randomUUID: ExpoCrypto.randomUUID,
});

// On a device there is no console to read, and a blank screen tells us nothing:
// surface ANY uncaught error — including a module-load error, which a React error
// boundary cannot catch — as visible text we can act on.
if (typeof window !== 'undefined') {
  const show = (what: string): void => {
    try {
      const el = document.createElement('pre');
      el.setAttribute('style', 'position:fixed;inset:0;z-index:2147483647;margin:0;padding:24px;background:#fff;color:#b00020;font:12px/1.45 Menlo,monospace;white-space:pre-wrap;overflow:auto');
      el.textContent = `CoActOS error:\n\n${what}`;
      document.body.appendChild(el);
    } catch { /* nothing more we can do */ }
  };
  /** Render a thrown value as name + message + stack, whatever shape it came in. */
  const describe = (err: unknown, fallback: string): string => {
    const e = err as { name?: unknown; message?: unknown; stack?: unknown } | null | undefined;
    const name = typeof e?.name === 'string' ? e.name : 'Error';
    const message = typeof e?.message === 'string' ? e.message : '';
    const stack = typeof e?.stack === 'string' ? e.stack : '';
    const head = message ? `${name}: ${message}` : fallback;
    return stack && !stack.startsWith(head) ? `${head}\n${stack}` : head;
  };
  window.addEventListener('error', (e) => show(describe(e.error, e.message)));
  window.addEventListener('unhandledrejection', (e) => {
    const reason = (e as PromiseRejectionEvent).reason;
    show(describe(reason, String(reason)));
  });
}
