/**
 * Sending to phones through Apple (APNs) and Google (FCM).
 *
 * Only here, because a push has to be signed with the CoActOS app's own keys, and
 * an organization's server must not hold those. The keys are files in one folder:
 * Apple's as they are downloaded (`AuthKey_<key id>.p8`), and Google's service
 * account as any `.json`. A missing one only switches that kind of phone off.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { createPrivateKey, createSign, sign } from 'node:crypto';
import { connect as http2Connect } from 'node:http2';

export type PushPlatform = 'apns' | 'fcm';

export interface PushKeys {
  apns: Array<{ keyId: string; pem: string }>;
  fcm?: ServiceAccount;
}

/** One phone, and what it shows. */
export interface PhonePush {
  platform: PushPlatform;
  token: string;
  title: string;
  body: string;
  data: Record<string, string>;
  /** A newer push with the same one takes the place of the older. */
  group: string;
  /** Which key and Apple service worked for this phone before. */
  route?: string | null;
}
/** `gone`: the app is no longer on that phone. */
export interface PushResult { sent: boolean; gone?: boolean; route?: string }

export interface ServiceAccount {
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
  apns(req: { url: string; jwt: string; topic: string; group: string; body: string }): Promise<number>;
  fcm(req: { url: string; accessToken: string; body: string }): Promise<number>;
  oauth(req: { url: string; body: string }): Promise<{ access_token: string; expires_in?: number }>;
}

const APNS_HOST = (env: 'production' | 'sandbox') => (env === 'sandbox' ? 'https://api.sandbox.push.apple.com' : 'https://api.push.apple.com');
const FCM_HOST = 'https://fcm.googleapis.com/v1';

function realTransport(): PushTransport {
  return {
    apns: ({ url, jwt, topic, group, body }) => new Promise((resolve, reject) => {
      const u = new URL(url);
      const session = http2Connect(`${u.protocol}//${u.host}`);
      const fail = (why: string) => { session.destroy(); reject(new Error(why)); };
      session.on('error', () => fail('apns connection failed'));
      session.setTimeout(10_000, () => fail('apns did not answer'));
      const req = session.request({
        ':method': 'POST',
        ':path': `${u.pathname}${u.search}`,
        authorization: `bearer ${jwt}`,
        'apns-topic': topic,
        'apns-push-type': 'alert',
        'apns-collapse-id': group,
        // Kept for a day for a phone that is off or out of reach.
        'apns-expiration': String(Math.floor(Date.now() / 1000) + 86_400),
        'content-type': 'application/json',
      });
      req.on('error', () => fail('apns request failed'));
      req.on('response', (headers) => { resolve(Number(headers[':status'] ?? 0)); session.close(); });
      req.end(body);
    }),
    fcm: async ({ url, accessToken, body }) => {
      const res = await fetch(url, { method: 'POST', headers: { authorization: `Bearer ${accessToken}`, 'content-type': 'application/json' }, body, signal: AbortSignal.timeout(10_000) }).catch(() => null);
      return res ? res.status : 0;
    },
    oauth: async ({ url, body }) => {
      const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body, signal: AbortSignal.timeout(10_000) });
      if (!res.ok) throw new Error(`fcm oauth failed: ${res.status}`);
      return res.json() as Promise<{ access_token: string; expires_in?: number }>;
    },
  };
}

/** The keys in a folder. An unreadable or unknown file is an error, so that a mistake shows at once. */
export function readPushKeys(dir: string): PushKeys {
  const keys: PushKeys = { apns: [] };
  for (const name of readdirSync(dir).filter((n) => !n.startsWith('.'))) {
    const text = readFileSync(`${dir}/${name}`, 'utf8');
    const apple = /^AuthKey_([A-Z0-9]{10})\.p8$/.exec(name);
    if (apple) {
      createPrivateKey(text);
      keys.apns.push({ keyId: apple[1], pem: text });
    } else if (name.endsWith('.json')) {
      const sa = JSON.parse(text) as ServiceAccount;
      if (!sa.client_email || !sa.private_key || !sa.project_id) throw new Error(`${name} is not a Google service account key.`);
      keys.fcm = sa;
    } else throw new Error(`${name} is not a push key. Apple's are named AuthKey_<key id>.p8, Google's end in .json.`);
  }
  return keys;
}

export class PushGateway {
  readonly #keys: PushKeys;
  readonly #teamId: string;
  readonly #topic: string;
  readonly #transport: PushTransport;
  readonly #now: () => number;
  #apnsJwts = new Map<string, { jwt: string; at: number }>();
  #fcmAccess = '';
  #fcmAccessAt = 0;

  constructor(keys: PushKeys, app: { teamId?: string; bundleId?: string } = {}, deps: { transport?: PushTransport; now?: () => number } = {}) {
    if (keys.apns.length && !app.teamId) throw new Error('CONTROL_APNS_TEAM_ID is not set.');
    this.#keys = keys;
    this.#teamId = app.teamId ?? '';
    this.#topic = app.bundleId || 'org.coactos.sovereign';
    this.#transport = deps.transport ?? realTransport();
    this.#now = deps.now ?? (() => Math.floor(Date.now() / 1000));
  }

  sends(platform: PushPlatform): boolean {
    return platform === 'apns' ? this.#keys.apns.length > 0 : Boolean(this.#keys.fcm);
  }

  async send(p: PhonePush): Promise<PushResult> {
    if (!this.sends(p.platform)) return { sent: false };
    return p.platform === 'apns' ? this.#apple(p) : this.#google(p);
  }

  /**
   * An app from the store and one installed from a computer are reached through different Apple services,
   * and a key can be for either or both. The phone does not know which it is, so what works is found by trying.
   */
  async #apple(p: PhonePush): Promise<PushResult> {
    const routes = this.#keys.apns.flatMap((k) => (['production', 'sandbox'] as const).map((environment) => ({ ...k, environment, name: `${k.keyId} ${environment}` })))
      .sort((a, b) => Number(b.name === p.route) - Number(a.name === p.route));
    const body = JSON.stringify({ aps: { alert: { title: p.title, body: p.body }, sound: 'default', 'thread-id': p.group }, data: p.data });
    const answers: string[] = [];
    for (const r of routes) {
      const status = await this.#transport.apns({ url: `${APNS_HOST(r.environment)}/3/device/${encodeURIComponent(p.token)}`, jwt: this.#apnsToken(r), topic: this.#topic, group: p.group, body });
      if (status === 200) return { sent: true, route: r.name };
      if (status === 410) return { sent: false, gone: true };
      answers.push(`${r.name}: ${status}`);
      // Anything else than "not this phone" or "not this key" would be the same on another route.
      if (status !== 400 && status !== 403) break;
    }
    console.error(`[push] apple refused (${answers.join(', ')})`);
    return { sent: false };
  }

  async #google(p: PhonePush): Promise<PushResult> {
    const status = await this.#transport.fcm({
      url: `${FCM_HOST}/projects/${this.#keys.fcm!.project_id}/messages:send`, accessToken: await this.#fcmToken(),
      body: JSON.stringify({ message: {
        token: p.token, notification: { title: p.title, body: p.body }, data: p.data,
        // Kept for a day for a phone that is off or out of reach.
        android: { priority: 'high', ttl: '86400s', notification: { channel_id: 'news', tag: p.group } },
      } }),
    });
    if (status === 200) return { sent: true };
    if (status === 404) return { sent: false, gone: true };
    console.error(`[push] google refused (${status})`);
    return { sent: false };
  }

  #apnsToken(key: { keyId: string; pem: string }): string {
    const now = this.#now();
    const have = this.#apnsJwts.get(key.keyId);
    if (have && now - have.at < 3000) return have.jwt;
    const jwt = apnsJwt(key.pem, key.keyId, this.#teamId, now);
    this.#apnsJwts.set(key.keyId, { jwt, at: now });
    return jwt;
  }

  async #fcmToken(): Promise<string> {
    const sa = this.#keys.fcm!;
    const now = this.#now();
    if (this.#fcmAccess && now - this.#fcmAccessAt < 3000) return this.#fcmAccess;
    const res = await this.#transport.oauth({
      url: sa.token_uri ?? 'https://oauth2.googleapis.com/token',
      body: `grant_type=${encodeURIComponent('urn:ietf:params:oauth:grant-type:jwt-bearer')}&assertion=${encodeURIComponent(fcmOauthJwt(sa, 'https://www.googleapis.com/auth/firebase.messaging', now))}`,
    });
    this.#fcmAccess = res.access_token;
    this.#fcmAccessAt = now;
    return this.#fcmAccess;
  }
}
