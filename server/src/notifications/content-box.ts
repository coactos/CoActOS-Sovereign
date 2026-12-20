/**
 * At-rest encryption for notification content (title, body, link).
 *
 * Notifications are authored by the instance itself, so unlike chat (which is
 * end-to-end encrypted and only relayed) the server necessarily sees the content
 * it writes. This box protects the *stored copy*: a leaked backup, snapshot or the
 * raw SQLite file alone does not reveal the feed. It cannot help against a
 * compromised running server, which holds the key in memory too.
 *
 * AES-256-GCM, key derived with HKDF-SHA256 from the instance's dedicated
 * `notification_secret` (secrets.ts), so the app DB and the key are separate files.
 */
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';

export class NotificationContentBox {
  readonly #key: Buffer;

  constructor(notificationSecret: string) {
    this.#key = Buffer.from(hkdfSync('sha256', notificationSecret, 'coactos', 'coactos notification content v1', 32));
  }

  seal(plain: string): string {
    const iv = randomBytes(12);
    const c = createCipheriv('aes-256-gcm', this.#key, iv);
    const ct = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
    return ['v1', iv.toString('base64url'), c.getAuthTag().toString('base64url'), ct.toString('base64url')].join(':');
  }

  open(sealed: string): string {
    const [v, iv, tag, ct] = sealed.split(':');
    if (v !== 'v1') throw new Error('unknown notification content format');
    const d = createDecipheriv('aes-256-gcm', this.#key, Buffer.from(iv, 'base64url'));
    d.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([d.update(Buffer.from(ct, 'base64url')), d.final()]).toString('utf8');
  }

  /** Open it if it is sealed, else pass through (a stray legacy row must not break the feed). */
  openOr(sealed: string): string {
    return sealed.startsWith('v1:') ? this.open(sealed) : sealed;
  }
}
