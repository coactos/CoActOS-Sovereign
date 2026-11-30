/**
 * Biometric unlock (D-25) — a convenience layer above the passphrase, never a
 * replacement for it.
 *
 * The passphrase is what actually decrypts this device's seed, and forgetting your
 * biometrics must never strand your identity. So: after a successful **passphrase**
 * unlock, the passphrase is written to the OS keystore (Keychain /
 * EncryptedSharedPreferences) and a later launch offers "unlock with Face ID /
 * fingerprint" — with typing it still always available.
 *
 * Two plugins do the work, both reached through the Capacitor global rather than an
 * import (the UI is a web bundle, and its plugins live in the shell:
 * `device-shell/package.json` pins `@aparajita/capacitor-biometric-auth` and
 * `@aparajita/capacitor-secure-storage` — both Swift/SPM-ready, which the first
 * candidate was not). The port below mirrors exactly the surface we use from them.
 * Where they are absent (a plain browser, or a shell built without them) every function
 * reports "not available" and the UI simply does not offer it.
 *
 * On iOS the item is stored `whenPasscodeSetThisDeviceOnly`: device-only, never iCloud,
 * and requiring a device passcode. The biometric check itself gates the read in our code,
 * which is the strongest thing these plugins expose — noted in the README so nobody
 * mistakes it for OS-enforced item protection.
 *
 * Nothing secret is stored by this module: the passphrase goes to the OS keystore, and
 * localStorage only learns *which* identity was enrolled, so we can offer it by name.
 */

/** What we use from `@aparajita/capacitor-biometric-auth` and `-secure-storage`. */
export interface BiometricPort {
  /** `BiometricAuth.checkBiometry()` — also required once before `authenticate()`. */
  checkBiometry(): Promise<{ isAvailable: boolean; biometryType?: number; reason?: string }>;
  /** `BiometricAuth.authenticate(options)` — resolves on success, rejects with a `code`. */
  authenticate(options: { reason: string; cancelTitle?: string; allowDeviceCredential?: boolean }): Promise<void>;
  /** `SecureStorage.get(key)` — the OS keystore (Keychain / EncryptedSharedPreferences). */
  get(key: string): Promise<unknown>;
  /** `SecureStorage.set(key, data, convertDate, sync, access)` — `access` is iOS-only. */
  set(key: string, data: unknown, convertDate?: boolean, sync?: boolean, access?: number): Promise<void>;
  /** `SecureStorage.remove(key)`. */
  remove(key: string): Promise<boolean>;
}

/**
 * The two plugins, when the shell has them; null in a browser or a shell built without
 * them. Both are needed to do anything: one prompts, the other holds the secret.
 */
export function biometricPort(): BiometricPort | null {
  const cap = (globalThis as { Capacitor?: { Plugins?: Record<string, unknown> } }).Capacitor;
  const auth = cap?.Plugins?.BiometricAuth as Partial<BiometricPort> | undefined;
  const store = cap?.Plugins?.SecureStorage as Partial<BiometricPort> | undefined;
  if (!auth || !store) return null;
  if (typeof auth.authenticate !== 'function' || typeof auth.checkBiometry !== 'function') return null;
  if (typeof store.get !== 'function' || typeof store.set !== 'function' || typeof store.remove !== 'function') return null;
  return {
    checkBiometry: auth.checkBiometry.bind(auth) as BiometricPort['checkBiometry'],
    authenticate: auth.authenticate.bind(auth) as BiometricPort['authenticate'],
    get: store.get.bind(store) as BiometricPort['get'],
    set: store.set.bind(store) as BiometricPort['set'],
    remove: store.remove.bind(store) as BiometricPort['remove'],
  };
}

/** `KeychainAccess.whenPasscodeSetThisDeviceOnly`: never leaves the device, needs a passcode. */
export const KEYCHAIN_WHEN_PASSCODE_SET_THIS_DEVICE_ONLY = 4;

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

/**
 * `BiometryErrorType` values we act on. A cancel is not a failure — it means "let me type
 * it" — and a lockout or a missing passcode is something the person can fix in Settings,
 * so each gets words rather than a stack trace.
 */
const codes: Record<string, string> = {
  biometryNotAvailable: 'This device has no biometric sensor, so it cannot unlock CoActOS by itself.',
  biometryNotEnrolled: 'No fingerprint or face is set up on this device yet. Add one in the device settings.',
  biometryLockout: 'Biometric unlock is locked after too many attempts. Unlock the device with its passcode, then try again.',
  passcodeNotSet: 'Set a passcode for this device first — biometrics need one to fall back on.',
  noDeviceCredential: 'This device has no passcode or biometrics set up yet.',
  authenticationFailed: 'That did not match. Try again, or type your passphrase.',
  invalidContext: 'The device would not show the biometric prompt just now. Try again in a moment.',
  notInteractive: 'The biometric prompt could not be shown. Try again from the app.',
};

/** A cancel means "not now", not "something broke". */
const CANCELLED = new Set(['userCancel', 'systemCancel', 'appCancel', 'userFallback']);

const reasonFrom = (err: unknown): { message: string; cancelled: boolean } => {
  const code = String((err as { code?: unknown })?.code ?? '');
  if (CANCELLED.has(code)) return { message: 'Cancelled.', cancelled: true };
  return { message: codes[code] ?? (err as Error)?.message ?? 'Biometric unlock failed.', cancelled: false };
};

/** How this device's biometrics are named, as the plugin reports them (BiometryType). */
function labelFor(biometryType: number): string {
  switch (biometryType) {
    case 1: return 'Touch ID';
    case 2: return 'Face ID';
    case 3: return 'fingerprint';
    case 4: return 'face unlock';
    case 5: return 'iris';
    default: return 'biometrics';
  }
}

/** Is biometric unlock possible on this device at all? */
export async function biometricSupport(port: BiometricPort | null = biometricPort()): Promise<BiometricSupport> {
  if (!port) return { available: false, label: 'biometrics' };
  try {
    const r = await port.checkBiometry();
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
 * person the key. Only then is the passphrase written to the OS keystore — device-only,
 * and never synced to iCloud.
 */
export async function enrollBiometric(
  name: string, passphrase: string, port: BiometricPort | null = biometricPort(),
): Promise<void> {
  if (!port || !name) throw new BiometricError('This device cannot do biometric unlock.');
  const ready = await biometricSupport(port);
  if (!ready.available) throw new BiometricError('No fingerprint or face is set up on this device yet.');
  try {
    await port.authenticate({ reason: 'Use your biometrics for CoActOS next time', cancelTitle: 'Cancel' });
  } catch (err) {
    const { message, cancelled } = reasonFrom(err);
    throw new BiometricError(message, cancelled);
  }
  await port.set(
    unlockServerFor(name),
    JSON.stringify({ name, passphrase }),
    false, // convertDate
    false, // sync to iCloud — an unlock secret stays on this device
    KEYCHAIN_WHEN_PASSCODE_SET_THIS_DEVICE_ONLY,
  );
  try { globalThis.localStorage?.setItem(MARKER, JSON.stringify({ name })); } catch { /* storage unavailable */ }
}

/**
 * Unlock with biometrics: the OS prompts, and the stored passphrase is read only after it
 * passes. Returns null when the person cancels (not an error — they can type it), and
 * throws when it genuinely failed, in which case no secret is returned.
 */
export async function unlockWithBiometric(
  port: BiometricPort | null = biometricPort(),
): Promise<{ name: string; passphrase: string } | null> {
  const name = enrolledAgent();
  if (!port || !name) return null;
  if (!(await biometricSupport(port)).available) return null; // no biometry here: never prompt
  try {
    await port.authenticate({ reason: 'Unlock CoActOS', cancelTitle: 'Use passphrase' });
  } catch (err) {
    const { message, cancelled } = reasonFrom(err);
    if (cancelled) return null;
    throw new BiometricError(message);
  }
  const raw = await port.get(unlockServerFor(name));
  if (typeof raw !== 'string' || !raw) throw new BiometricError('There is no stored passphrase on this device.');
  const parsed = JSON.parse(raw) as { name?: unknown; passphrase?: unknown };
  if (typeof parsed.passphrase !== 'string' || !parsed.passphrase) {
    throw new BiometricError('The stored passphrase on this device is unreadable.');
  }
  return { name: typeof parsed.name === 'string' && parsed.name ? parsed.name : name, passphrase: parsed.passphrase };
}

/** Turn it off. The passphrase stays the way in; nothing else about the device changes. */
export async function forgetBiometric(port: BiometricPort | null = biometricPort()): Promise<void> {
  const name = enrolledAgent();
  if (port && name) {
    try { await port.remove(unlockServerFor(name)); } catch { /* already gone */ }
  }
  try { globalThis.localStorage?.removeItem(MARKER); } catch { /* storage unavailable */ }
}
