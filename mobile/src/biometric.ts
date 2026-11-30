/**
 * Biometric unlock (D-25) — a convenience layer above the passphrase, never a
 * replacement for it.
 *
 * The passphrase is what actually decrypts this device's seed, and forgetting your
 * biometrics must never strand your identity. So: after a successful **passphrase**
 * unlock, the passphrase is handed to the OS keystore (Keychain / Keystore) **behind a
 * biometric-gated access option**, and a later launch can offer "unlock with Face ID /
 * fingerprint" — with typing it still always available.
 *
 * The plugin is reached through the Capacitor global rather than an import, because the
 * UI is a web bundle and its plugins live in the shell: `device-shell/package.json` pins
 * `capacitor-native-biometric@^4.2.2`, and the port below mirrors exactly the surface we
 * use from it. Where it is absent (a plain browser, or a shell built before the
 * dependency was added) every function reports "not available" and the UI simply does not
 * offer it.
 *
 * Nothing secret is stored by this module: the passphrase goes to the OS keystore, and
 * localStorage only learns *which* identity was enrolled, so we can offer it by name.
 */

/** What we use from `capacitor-native-biometric` (see its definitions.d.ts). */
export interface BiometricPort {
  isAvailable(options: { useFallback: boolean }): Promise<{ isAvailable: boolean; biometryType: number }>;
  verifyIdentity(options: {
    reason?: string; title?: string; subtitle?: string; description?: string; negativeButtonText?: string; maxAttempts?: number;
  }): Promise<void>;
  getCredentials(options: { server: string }): Promise<{ username: string; password: string }>;
  setCredentials(options: { username: string; password: string; server: string }): Promise<void>;
  deleteCredentials(options: { server: string }): Promise<void>;
}

/** The plugin, when the shell has it; null in a browser or a shell without it. */
export function biometricPort(): BiometricPort | null {
  const cap = (globalThis as { Capacitor?: { Plugins?: Record<string, unknown> } }).Capacitor;
  const plugin = cap?.Plugins?.NativeBiometric as BiometricPort | undefined;
  return plugin && typeof plugin.getCredentials === 'function' ? plugin : null;
}

export interface BiometricSupport {
  available: boolean;
  /** What to call it on this device: "Face ID", "fingerprint", … */
  label: string;
}

/** Which identity has biometric unlock on this device (never a secret). */
const MARKER = 'coactos-unlock:biometric';

/** The keystore entry we store under — one namespace per identity. */
export const unlockServerFor = (name: string): string => `coactos-unlock:${name}`;

export class BiometricError extends Error {
  readonly cancelled: boolean;

  constructor(message: string, cancelled = false) {
    super(message);
    this.cancelled = cancelled;
  }
}

/** The plugin's codes we act on (BiometricAuthError): user cancelled, and the rest. */
const APP_CANCEL = 11;
const codes: Record<number, string> = {
  1: 'This device has no biometric sensor, so it cannot unlock CoActOS by itself.',
  2: 'Too many failed attempts. Unlock the device with your passcode, then try again.',
  3: 'No fingerprint or face is set up on this device yet. Add one in the device settings.',
  4: 'Biometric authentication is temporarily locked. Try again in a moment.',
  10: 'That did not match. Try again, or type your passphrase.',
};

const reasonFrom = (err: unknown): { message: string; cancelled: boolean } => {
  const code = (err as { code?: number })?.code;
  if (code === APP_CANCEL) return { message: 'Cancelled.', cancelled: true };
  return { message: (code !== undefined ? codes[code] : undefined) ?? (err as Error)?.message ?? 'Biometric unlock failed.', cancelled: false };
};

/** How this device's biometrics are named, as the plugin reports them (BiometryType). */
function labelFor(biometryType: number): string {
  switch (biometryType) {
    case 1: return 'Touch ID';
    case 2: return 'Face ID';
    case 3: return 'fingerprint';
    case 4: return 'face unlock';
    case 5: return 'iris';
    case 6: return 'biometrics';
    default: return 'biometrics';
  }
}

/** Is biometric unlock possible on this device at all? */
export async function biometricSupport(port: BiometricPort | null = biometricPort()): Promise<BiometricSupport> {
  if (!port) return { available: false, label: 'biometrics' };
  try {
    const r = await port.isAvailable({ useFallback: false });
    return { available: Boolean(r?.isAvailable), label: labelFor(Number(r?.biometryType ?? 0)) };
  } catch {
    return { available: false, label: 'biometrics' };
  }
}

/** The identity enrolled on this device, or null. Never reads the keystore (no prompt). */
export function enrolledAgent(): string | null {
  try {
    const raw = globalThis.localStorage?.getItem(MARKER);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { name?: unknown };
    return typeof parsed.name === 'string' && parsed.name ? parsed.name : null;
  } catch {
    return null;
  }
}

/**
 * Turn it on. This runs **after** a passphrase unlock and asks for the biometric proof
 * first: enabling an unlock path without proving you are you would be handing the next
 * person the key. Only then is the passphrase handed to the OS keystore.
 */
export async function enrollBiometric(
  name: string, passphrase: string, port: BiometricPort | null = biometricPort(),
): Promise<void> {
  if (!port || !name) throw new BiometricError('This device cannot do biometric unlock.');
  try {
    await port.verifyIdentity({
      reason: 'Use your biometrics for CoActOS next time',
      title: 'Turn on biometric unlock',
      subtitle: name,
      description: 'Your passphrase stays in this device’s secure storage, released only by your biometrics.',
      negativeButtonText: 'Cancel',
    });
  } catch (err) {
    const { message, cancelled } = reasonFrom(err);
    throw new BiometricError(message, cancelled);
  }
  await port.setCredentials({ username: name, password: passphrase, server: unlockServerFor(name) });
  try { globalThis.localStorage?.setItem(MARKER, JSON.stringify({ name })); } catch { /* storage unavailable */ }
}

/**
 * Unlock with biometrics: the OS prompts, and releases the stored passphrase only if the
 * check passes. Returns null when the person cancels (not an error — they can type it),
 * and throws when it genuinely failed, in which case no secret is returned.
 */
export async function unlockWithBiometric(
  port: BiometricPort | null = biometricPort(),
): Promise<{ name: string; passphrase: string } | null> {
  const name = enrolledAgent();
  if (!port || !name) return null;
  try {
    const c = await port.getCredentials({ server: unlockServerFor(name) });
    if (!c?.password) throw new BiometricError('There is no stored passphrase on this device.');
    return { name: c.username || name, passphrase: c.password };
  } catch (err) {
    if (err instanceof BiometricError) throw err;
    const { message, cancelled } = reasonFrom(err);
    if (cancelled) return null;
    throw new BiometricError(message);
  }
}

/** Turn it off. The passphrase stays the way in; nothing else about the device changes. */
export async function forgetBiometric(port: BiometricPort | null = biometricPort()): Promise<void> {
  const name = enrolledAgent();
  if (port && name) {
    try { await port.deleteCredentials({ server: unlockServerFor(name) }); } catch { /* already gone */ }
  }
  try { globalThis.localStorage?.removeItem(MARKER); } catch { /* storage unavailable */ }
}
