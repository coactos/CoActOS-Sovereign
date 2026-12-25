/**
 * The master key in Google Cloud KMS. Google keeps it and never gives it out: it is asked to seal
 * or open one agent's key at a time. Whoever takes this machine's disk cannot open anything
 * without the Google account below, and that account can be shut off at Google.
 *
 * It signs in as a service account, with a statement it signs itself for this one service.
 */
import { createSign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { setTimeout as wait } from 'node:timers/promises';
import type { MasterKey } from './keys.js';

const API = 'https://cloudkms.googleapis.com/';
const KEY = /^projects\/[^/\s]+\/locations\/[^/\s]+\/keyRings\/[^/\s]+\/cryptoKeys\/[^/\s]+$/;
const LIFE_S = 3600;
const TRIES = 4;

export interface KmsOptions { api?: string; fetch?: typeof fetch; now?: () => number; pauseMs?: number }

/** `key`: projects/…/locations/…/keyRings/…/cryptoKeys/…  `account`: the service account's JSON key file. */
export function googleMasterKey(key: string, account: string, opts: KmsOptions = {}): MasterKey {
  if (!KEY.test(key)) throw new Error('AGENTS_KMS_KEY must look like projects/…/locations/…/keyRings/…/cryptoKeys/…');
  const now = opts.now ?? Date.now;
  let who: { type?: string; client_email: string; private_key: string; private_key_id: string };
  try {
    who = JSON.parse(readFileSync(account, 'utf8'));
  } catch (err) {
    throw new Error(`The Google service account file ${account} could not be read: ${(err as NodeJS.ErrnoException).code ?? 'it is not JSON'}`);
  }
  if (who.type !== 'service_account' || !who.client_email || !who.private_key || !who.private_key_id) throw new Error(`${account} is not a key file of a Google service account.`);

  let signed: { text: string; until: number } | null = null;
  const bearer = (): string => {
    const at = Math.floor(now() / 1000);
    if (!signed || at > signed.until) {
      const part = (v: object) => Buffer.from(JSON.stringify(v)).toString('base64url');
      const body = `${part({ alg: 'RS256', typ: 'JWT', kid: who.private_key_id })}.${part({ iss: who.client_email, sub: who.client_email, aud: API, iat: at, exp: at + LIFE_S })}`;
      signed = { text: `${body}.${createSign('RSA-SHA256').update(body).sign(who.private_key, 'base64url')}`, until: at + LIFE_S - 300 };
    }
    return signed.text;
  };

  const ask = async (what: 'encrypt' | 'decrypt', body: Record<string, string>): Promise<Record<string, unknown>> => {
    for (let n = 1; ; n++) {
      let problem: string;
      try {
        const r = await (opts.fetch ?? fetch)(`${opts.api ?? API}v1/${key}:${what}`, {
          method: 'POST', headers: { authorization: `Bearer ${bearer()}`, 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(10_000),
        });
        const a = await r.json().catch(() => ({})) as Record<string, any>;
        if (r.ok) return a;
        problem = `${r.status} ${a.error?.message ?? ''}`.trim();
        if (r.status !== 429 && r.status < 500) throw Object.assign(new Error(`Google KMS refused: ${problem}`), { final: true });
      } catch (err) {
        if ((err as { final?: boolean }).final) throw err;
        problem = (err as Error).message;
      }
      if (n === TRIES) throw new Error(`Google KMS could not be reached: ${problem}`);
      await wait((opts.pauseMs ?? 500) * 2 ** (n - 1));
    }
  };

  const text = (v: unknown): Buffer => {
    if (typeof v !== 'string') throw new Error('Google KMS gave an answer without a key in it.');
    return Buffer.from(v, 'base64');
  };
  const about64 = (about: string) => Buffer.from(about, 'utf8').toString('base64');
  const open = async (sealed: Buffer, about: string) =>
    text((await ask('decrypt', { ciphertext: sealed.toString('base64'), additionalAuthenticatedData: about64(about) })).plaintext);

  return {
    open,
    async seal(plain, about) {
      const sealed = text((await ask('encrypt', { plaintext: plain.toString('base64'), additionalAuthenticatedData: about64(about) })).ciphertext);
      // A key damaged on its way there would only be noticed when it is too late.
      if (!(await open(sealed, about)).equals(plain)) throw new Error('Google KMS did not give back the key it was given.');
      return sealed;
    },
  };
}
