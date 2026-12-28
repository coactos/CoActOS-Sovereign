/**
 * The key made from the passphrase (Argon2id), on an iPhone or iPad.
 *
 * iOS lets no app turn JavaScript into machine code, except in a WebView. Here one
 * derivation takes several seconds and an unlock needs six, so the WebView does them
 * (mobile/src/passphrase-key.ts). It gets the salt only: it already has the passphrase,
 * which the person has just typed there. Without an answer it is worked out here.
 */
const PATIENCE_MS = 15_000;

export function passphraseKeys(channel, send, { slow = process.platform === 'ios', patience = PATIENCE_MS } = {}) {
  let current = null;
  let seq = 0;
  const waiting = new Map();

  channel.on('derived', ({ id, key } = {}) => {
    const done = waiting.get(id);
    waiting.delete(id);
    done?.(typeof key === 'string' ? new Uint8Array(Buffer.from(key, 'base64')) : null);
  });

  // Asked by patches/argon2-shim. Null: work it out yourself.
  if (slow) globalThis.coactosDeriveKey = async (passphrase, salt, { m, t, p, dkLen }) => {
    if (current === null || passphrase !== current) return null;
    const id = `key-${++seq}`;
    const key = await new Promise((resolve) => {
      const timer = setTimeout(() => { waiting.delete(id); resolve(null); }, patience);
      waiting.set(id, (k) => { clearTimeout(timer); resolve(k); });
      send('derive', { id, salt: Buffer.from(salt).toString('base64'), m, t, p, dkLen });
    });
    if (key?.length === dkLen) return key;
    current = null; // It does not answer: no more waiting for it during this unlock.
    return null;
  };

  /** While `fn` runs, the WebView knows this passphrase. */
  return async (passphrase, fn) => {
    current = passphrase;
    try { return await fn(); } finally { current = null; }
  };
}
