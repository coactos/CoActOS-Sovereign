/**
 * Native push notifications (APNs on iOS, FCM on Android).
 *
 * The device shell receives pushes; the organization's server has CoActOS's
 * sending service say that there is something new (see `server/src/push`). This module is the only place that names
 * `@capacitor/push-notifications`, mirroring the biometric port (`biometric.ts`):
 * imported (so it registers on `Capacitor.Plugins`), gated on a native platform,
 * and a no-op in a browser or the plain web app.
 */
import { Capacitor } from '@capacitor/core';
import { PushNotifications } from '@capacitor/push-notifications';

export type PushPlatform = 'apns' | 'fcm';

/** A device token plus the platform whose gateway delivers it. */
export interface PushRegistration {
  token: string;
  platform: PushPlatform;
}

/** The slice of `@capacitor/push-notifications` the rest of the app uses. */
export interface PushPort {
  requestPermissions(): Promise<unknown>;
  register(): Promise<unknown>;
  addListener(event: string, cb: (arg: unknown) => void): Promise<unknown>;
  /** Android only: the kind of notification these are, which decides whether they pop up. */
  createChannel?(channel: { id: string; name: string; importance: 4; visibility: 0 }): Promise<unknown>;
}

/** The push plugin when this is the native shell; null in a browser / web app. */
export function pushPort(): PushPort | null {
  if (!Capacitor.isNativePlatform()) return null;
  const p = PushNotifications as unknown as Partial<PushPort>;
  if (typeof p.requestPermissions !== 'function' || typeof p.register !== 'function' || typeof p.addListener !== 'function') return null;
  return {
    requestPermissions: () => p.requestPermissions!(),
    register: () => p.register!(),
    addListener: (event, cb) => p.addListener!(event, cb),
    ...(pushPlatform() === 'fcm' ? { createChannel: (c) => p.createChannel!(c) } : {}),
  };
}

/** APNs on iOS, FCM on Android. */
export function pushPlatform(): PushPlatform {
  return Capacitor.getPlatform() === 'ios' ? 'apns' : 'fcm';
}

/** Whether native push is possible on this device. */
export function pushAvailable(): boolean {
  return pushPort() !== null;
}

/**
 * Ask for notification permission and register for push, resolving with the
 * token once the OS delivers it (the plugin's `registration` event), or null when
 * this is not a device, permission was refused, or no token arrives in time.
 * `timeoutMs` counts from the person's answer, so that thinking about it takes nothing away.
 */
export function requestPushRegistration(
  port: PushPort | null = pushPort(),
  platform: PushPlatform = pushPlatform(),
  timeoutMs = 5000,
): Promise<PushRegistration | null> {
  if (!port) return Promise.resolve(null);
  return new Promise((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (r: PushRegistration | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(r);
    };
    try {
      void port.addListener('registration', (arg: unknown) => {
        const t = typeof (arg as { value?: unknown })?.value === 'string' ? (arg as { value: string }).value : null;
        if (t) finish({ token: t, platform });
      }).catch(() => {});
      void port.addListener('registrationError', () => finish(null)).catch(() => {});
      void Promise.resolve().then(() => port.requestPermissions()).then((answer) => {
        if ((answer as { receive?: string } | null)?.receive === 'denied') { finish(null); return undefined; }
        // The same id as in control/src/push-gateway.ts. On a locked phone Android hides what these say if the person asked it to.
        void port.createChannel?.({ id: 'news', name: 'Messages and news', importance: 4, visibility: 0 }).catch(() => {});
        if (!settled) timer = setTimeout(() => finish(null), timeoutMs);
        return port.register();
      }).catch(() => finish(null));
    } catch {
      finish(null);
    }
  });
}

let cached: Promise<PushRegistration | null> | null = null;

/** The device's push registration, asked of the OS once per launch, and again if it gave none. */
export function devicePushRegistration(): Promise<PushRegistration | null> {
  if (!cached) cached = requestPushRegistration().catch(() => null).then((r) => { if (!r) cached = null; return r; });
  return cached;
}

/** When a notification is tapped (cold start or background), hand its data to the router. */
export function onPushActionPerformed(
  cb: (data: Record<string, unknown>) => void,
  port: PushPort | null = pushPort(),
): void {
  if (!port) return;
  void port.addListener('pushNotificationActionPerformed', (arg: unknown) => {
    const n = (arg as { notification?: { data?: unknown } })?.notification;
    cb((n?.data ?? {}) as Record<string, unknown>);
  }).catch(() => {});
}

/** The page a tapped notification leads to. iOS puts what the server sent one level deeper than Android. */
export function pushDestination(raw: Record<string, unknown>, orgs: ReadonlyArray<{ url: string; domain?: string }>): string {
  const d = (raw.data && typeof raw.data === 'object' ? raw.data : raw) as Record<string, unknown>;
  const host = (url: string) => { try { return new URL(url).host; } catch { return ''; } };
  const org = orgs.find((o) => typeof d.instance === 'string' && (o.domain === d.instance || host(o.url) === d.instance));
  if (org && typeof d.conversationId === 'string' && /^[\w-]+$/.test(d.conversationId)) return `/org/${encodeURIComponent(org.url)}/chat/${d.conversationId}`;
  return '/notifications';
}
