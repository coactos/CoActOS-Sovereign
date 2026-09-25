/**
 * Hand-off for the recovery phrase between "create identity" and "show phrase".
 * Kept in memory only: never put the phrase in a route parameter or storage.
 */
let mnemonic: string | null = null;

export const pendingPhrase = {
  set(value: string) { mnemonic = value; },
  take(): string | null { const m = mnemonic; mnemonic = null; return m; },
};
