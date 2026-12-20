/**
 * Native push to mobile devices (APNs on iOS, FCM on Android).
 *
 * One interface, one implementation (apns-fcm.ts): the instance sends the
 * platform push itself — no third-party SaaS in the delivery path. Apple and
 * Google are unavoidable platform gatekeepers, so pushes carry no notification
 * content (a static, generic wake-up) and the device pulls the real feed over
 * its own TLS channel.
 */
export type PushPlatform = 'apns' | 'fcm';

export interface PushMessage {
  /** Delivery platform, chosen from the device's registered token type. */
  platform: PushPlatform;
  /** The platform push token (APNs device token or FCM registration token). */
  to: string;
  /** Static, generic title shown by the OS (never notification content). */
  title: string;
  body?: string;
  /** Routing data the device uses to open the right instance and screen. */
  data: Record<string, string>;
}

export interface PushSender {
  send(messages: PushMessage[]): Promise<void>;
}
