/**
 * APNs + FCM push sender (direct, self-hosted).
 *
 * iOS devices register an APNs device token; Android devices register an FCM
 * registration token. The instance sends to each platform's own gateway over
 * TLS. Credentials are optional per instance (app-scoped, shared across
 * self-hosted instances by default) and read from files at boot, so a missing
 * credential simply disables that platform.
 */
import { readFileSync } from 'node:fs';
import { createPrivateKey, createSign, sign } from 'node:crypto';
import { connect as http2Connect } from 'node:http2';
import type { PushMessage, PushSender } from './push.js';

export interface ApnsConfig {
  /** Path to the APNs Auth Key (.p8, PKCS#8 EC P-256). */
  keyPath: string;
  /** The key id shown in the Apple Developer portal. */
  keyId: string;
  /** Your Apple Developer Team ID. */
  teamId: string;
  /** The app's bundle id (also the APNs topic), e.g. org.coactos.sovereign. */
  bundleId: string;
  /** Which APNs environment this key is for (drives the endpoint). Defaults to production. */
  environment?: 'production' | 'sandbox';
}

export interface FcmConfig {
  /** Path to the Firebase service-account JSON (for OAuth2). */
  serviceAccountPath: string;
  /** The Firebase project id (defaults to the service account's project_id). */
  projectId?: string;
}

export interface PushConfig {
  apns?: ApnsConfig;
  fcm?: FcmConfig;
}

interface ServiceAccount {
  client_email: string;
  private_key: string;
  project_id: string;
  token_uri?: string;
}

const b64url = (b: Uint8Array | Buffer) => Buffer.from(b).toString('base64url');

/** ES256 JWT for APNs (raw r||s signature, as the JWT requires). */
export function apnsJwt(pem: string, keyId: string, teamId: string, now = Math.floor(Date.now() / 1000)): string {
  const header = b64url(Buffer.from(JSON.stringify({ alg: 'ES256', kid: keyId })));
  const claims = b64url(Buffer.from(JSON.stringify({ iss: teamId, iat: now })));
  const input = `${header}.${claims}`;
  const sig = sign('sha256', Buffer.from(input), { key: createPrivateKey(pem), dsaEncoding: 'ieee-p1363' });
  return `${input}.${b64url(sig)}`;
}

/** RS256 JWT for the FCM OAuth2 token exchange. */
export function fcmOauthJwt(sa: ServiceAccount, scope: string, now = Math.floor(Date.now() / 1000)): string {
  const header = b64url(Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })));
  const claims = b64url(Buffer.from(JSON.stringify({
    iss: sa.client_email, scope, aud: sa.token_uri ?? 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600,
  })));
  const input = `${header}.${claims}`;
  const signer = createSign('RSA-SHA256');
  signer.update(input);
  signer.end();
  return `${input}.${b64url(signer.sign(sa.private_key))}`;
}

/** Transport seam so the sender is testable without phone credentials. */
export interface PushTransport {
  apns(req: { url: string; jwt: string; topic: string; body: string }): Promise<number>;
  fcm(req: { url: string; accessToken: string; body: string }): Promise<number>;
  oauth(req: { url: string; body: string }): Promise<{ access_token: string; expires_in?: number }>;
}

const APNS_HOST = (env: 'production' | 'sandbox') => (env === 'sandbox' ? 'https://api.sandbox.push.apple.com' : 'https://api.push.apple.com');
const FCM_HOST = 'https://fcm.googleapis.com/v1';

function realTransport(): PushTransport {
  return {
    apns: ({ url, jwt, topic, body }) => new Promise((resolve, reject) => {
      const u = new URL(url);
      const session = http2Connect(`${u.protocol}//${u.host}`);
      session.on('error', () => reject(new Error('apns connection failed')));
      const req = session.request({
        ':method': 'POST',
        ':path': `${u.pathname}${u.search}`,
        authorization: `bearer ${jwt}`,
        'apns-topic': topic,
        'apns-push-type': 'alert',
        // Kept for a day for a phone that is off or out of reach.
        'apns-expiration': String(Math.floor(Date.now() / 1000) + 86_400),
        'content-type': 'application/json',
      });
      req.on('error', () => { session.close(); reject(new Error('apns request failed')); });
      req.on('response', (headers) => { resolve(Number(headers[':status'] ?? 0)); session.close(); });
      req.end(body);
    }),
    fcm: async ({ url, accessToken, body }) => {
      const res = await fetch(url, { method: 'POST', headers: { authorization: `Bearer ${accessToken}`, 'content-type': 'application/json' }, body }).catch(() => null);
      return res ? res.status : 0;
    },
    oauth: async ({ url, body }) => {
      const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body });
      if (!res.ok) throw new Error(`fcm oauth failed: ${res.status}`);
      return res.json() as Promise<{ access_token: string; expires_in?: number }>;
    },
  };
}

export class ApnsFcmPushSender implements PushSender {
  readonly #apns?: { pem: string; keyId: string; teamId: string; topic: string; environment: 'production' | 'sandbox' };
  readonly #fcm?: { projectId: string; sa: ServiceAccount };
  readonly #transport: PushTransport;
  readonly #now: () => number;
  #apnsJwt = '';
  #apnsJwtAt = 0;
  #fcmAccess = '';
  #fcmAccessAt = 0;

  constructor(cfg: PushConfig = {}, deps: { transport?: PushTransport; now?: () => number } = {}) {
    if (cfg.apns?.keyPath) {
      const a = cfg.apns;
      if (!a.keyId || !a.teamId || !a.bundleId) throw new Error('APNs push needs keyId, teamId and bundleId');
      this.#apns = { pem: readFileSync(a.keyPath, 'utf8'), keyId: a.keyId, teamId: a.teamId, topic: a.bundleId, environment: a.environment ?? 'production' };
    }
    if (cfg.fcm?.serviceAccountPath) {
      const sa = JSON.parse(readFileSync(cfg.fcm.serviceAccountPath, 'utf8')) as ServiceAccount;
      if (!sa.client_email || !sa.private_key) throw new Error('FCM service account is missing client_email or private_key');
      this.#fcm = { projectId: cfg.fcm.projectId ?? sa.project_id ?? '', sa };
    }
    this.#transport = deps.transport ?? realTransport();
    this.#now = deps.now ?? (() => Math.floor(Date.now() / 1000));
  }

  async send(messages: PushMessage[]): Promise<void> {
    if (!messages.length) return;
    await Promise.all(messages.map((m) => this.#sendOne(m).catch((err) => console.error('[push] send failed:', (err as Error).message))));
  }

  async #sendOne(m: PushMessage): Promise<void> {
    if (m.platform === 'apns') {
      if (!this.#apns) return;
      const jwt = this.#apnsToken();
      const status = await this.#transport.apns({
        url: `${APNS_HOST(this.#apns.environment)}/3/device/${encodeURIComponent(m.to)}`, jwt, topic: this.#apns.topic,
        body: JSON.stringify({ aps: { alert: { title: m.title, ...(m.body ? { body: m.body } : {}) }, sound: 'default' }, data: m.data }),
      });
      if (status !== 200) console.error(`[push] apns status ${status}`);
      return;
    }
    if (m.platform === 'fcm') {
      if (!this.#fcm) return;
      const accessToken = await this.#fcmToken();
      const status = await this.#transport.fcm({
        url: `${FCM_HOST}/projects/${this.#fcm.projectId}/messages:send`, accessToken,
        body: JSON.stringify({ message: { token: m.to, notification: { title: m.title, ...(m.body ? { body: m.body } : {}) }, data: m.data, android: { priority: 'high' } } }),
      });
      if (status !== 200) console.error(`[push] fcm status ${status}`);
    }
  }

  #apnsToken(): string {
    if (!this.#apns) throw new Error('apns not configured');
    const now = this.#now();
    if (this.#apnsJwt && now - this.#apnsJwtAt < 3000) return this.#apnsJwt;
    this.#apnsJwt = apnsJwt(this.#apns.pem, this.#apns.keyId, this.#apns.teamId, now);
    this.#apnsJwtAt = now;
    return this.#apnsJwt;
  }

  async #fcmToken(): Promise<string> {
    if (!this.#fcm) throw new Error('fcm not configured');
    const now = this.#now();
    if (this.#fcmAccess && now - this.#fcmAccessAt < 3000) return this.#fcmAccess;
    const jwt = fcmOauthJwt(this.#fcm.sa, 'https://www.googleapis.com/auth/firebase.messaging', now);
    const tokenUri = this.#fcm.sa.token_uri ?? 'https://oauth2.googleapis.com/token';
    const res = await this.#transport.oauth({
      url: tokenUri,
      body: `grant_type=${encodeURIComponent('urn:ietf:params:oauth:grant-type:jwt-bearer')}&assertion=${encodeURIComponent(jwt)}`,
    });
    this.#fcmAccess = res.access_token;
    this.#fcmAccessAt = now;
    return this.#fcmAccess;
  }
}

