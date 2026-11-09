/**
 * The device shell's connection to org instances (S3, client half): a REST
 * `InstanceClient` plus sign-in by the embedded agent's VTA key (no context key).
 * Org bookkeeping lives in localStorage — the shell has no expo-sqlite.
 */
import { InstanceClient, signedStatement } from '@coactos/client-core';
import { identityDid, identitySign } from './agent';

export interface SavedInstance {
  url: string;
  orgName: string;
  role: 'founding_admin' | 'member';
  addedAt: number;
}

const KEY = 'coactos-shell:instances';
function read(): SavedInstance[] { try { return JSON.parse(localStorage.getItem(KEY) ?? '[]') as SavedInstance[]; } catch { return []; } }
function write(list: SavedInstance[]): void { localStorage.setItem(KEY, JSON.stringify(list)); }

/** The organizations this shell has signed into (localStorage). */
export const instances = {
  list: (): SavedInstance[] => read(),
  save: (i: Omit<SavedInstance, 'addedAt'>): void => {
    write([{ ...i, addedAt: Date.now() }, ...read().filter((x) => x.url !== i.url)]);
  },
  remove: (url: string): void => write(read().filter((x) => x.url !== url)),
};

const TOKEN_MARGIN_MS = 60_000;
const tokens = new Map<string, { token: string; expiresAt: number }>();

export class ShellClient {
  readonly #fetch: typeof fetch;
  constructor(fetchFn: typeof fetch = fetch) { this.#fetch = fetchFn; }

  client(instance: string): InstanceClient {
    return new InstanceClient(instance, this.#fetch);
  }

  /** A bearer token for this instance: the agent signs a login challenge with the VTA key. */
  async accessToken(instance: string): Promise<string> {
    const cached = tokens.get(instance);
    if (cached && cached.expiresAt - Date.now() > TOKEN_MARGIN_MS) return cached.token;
    const api = this.client(instance);
    const did = await identityDid();
    if (!did) throw new Error('No identity on this device — create one first.');
    const challenge = await api.challenge(did);
    const { signature } = await identitySign(signedStatement('login', challenge.domain, challenge.nonce, did));
    const { accessToken, expiresAt } = await api.login({ did, nonce: challenge.nonce, signature, signingKey: 'vta' });
    tokens.set(instance, { token: accessToken, expiresAt: new Date(expiresAt).getTime() });
    return accessToken;
  }

  forgetTokens(): void { tokens.clear(); }
}

let shell: ShellClient | null = null;
export function shellClient(): ShellClient { shell ??= new ShellClient(); return shell; }