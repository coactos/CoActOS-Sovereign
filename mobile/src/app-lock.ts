/**
 * Whether the identity on this phone was unlocked since the app started. Kept in memory
 * only, so every start is locked again. Free of React so it can be tested on its own.
 */

/** What the embedded agent does only for someone who has the passphrase or the 24 words. */
const UNLOCKS: ReadonlySet<string> = new Set(['open', 'restore.fromBackup', 'restore.unlock', 'restore.fromWords']);

/** The only pages there are before unlocking: the start, the unlock page, and bringing an identity back. */
const OPEN_PAGES: ReadonlySet<string> = new Set(['/', '/shell', '/restore', '/link', '/terms']);

let unlocked = false;
const listeners = new Set<() => void>();

export const appLock = {
  isUnlocked: (): boolean => unlocked,
  /** The agent carried out `op`. */
  succeeded(op: string): void {
    if (unlocked || !UNLOCKS.has(op)) return;
    unlocked = true;
    for (const tell of listeners) tell();
  },
  subscribe(tell: () => void): () => void {
    listeners.add(tell);
    return () => { listeners.delete(tell); };
  },
};

export const needsUnlock = (path: string, isUnlocked: boolean): boolean => !isUnlocked && !OPEN_PAGES.has(path);
