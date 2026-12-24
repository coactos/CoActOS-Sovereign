/**
 * The device shell's connection to org instances (S3, client half).
 *
 * Inside the shell the VTA lives in the embedded agent — the *same* CoActOS layer
 * the phone runs — exposed to the app as an `AgentHost` (`shell-host.ts`). So the
 * shell drives a real `CoactosClient`: sign-in, ceremonies, credentials and
 * relationships all work exactly as on an Android device.
 *
 * Org bookkeeping lives in localStorage (the shell has no expo-sqlite).
 */
import { CoactosClient, parseCoactosLink, type InstanceClient } from '@coactos/client-core';
import { instanceFetch, shellAgentHost } from './shell-host';

export interface SavedInstance {
  url: string;
  orgName: string;
  role: 'founding_admin' | 'member';
  /**
   * The organization's **VTN** — Spaces founded through this instance become VTCs
   * inside it, and this is what ties a Space to the server that hosts it.
   */
  vtnDid?: string | null;
  addedAt: number;
}

const KEY = 'coactos-shell:instances';
function read(): SavedInstance[] { try { return JSON.parse(localStorage.getItem(KEY) ?? '[]') as SavedInstance[]; } catch { return []; } }
function write(list: SavedInstance[]): void { localStorage.setItem(KEY, JSON.stringify(list)); }

/** The name the agent's keys are kept under; it is needed to unlock them. */
const NAME_KEY = 'coactos-shell:identity-name';
export const identityName = {
  get: (): string => { try { return localStorage.getItem(NAME_KEY) ?? ''; } catch { return ''; } },
  set: (name: string): void => { try { localStorage.setItem(NAME_KEY, name); } catch { /* storage unavailable */ } },
};

/** The organizations this shell has signed into (localStorage). */
export const instances = {
  list: (): SavedInstance[] => read(),
  save: (i: Omit<SavedInstance, 'addedAt'>): void => {
    write([{ ...i, addedAt: Date.now() }, ...read().filter((x) => x.url !== i.url)]);
  },
  remove: (url: string): void => write(read().filter((x) => x.url !== url)),
};

const ORG_KEY = 'coactos-shell:current-org';
/** What the pull-down has selected: an organization's address, or `PERSONAL_PLACE` (see place.ts). Null until something is chosen. */
export const currentOrg = {
  get: (): string | null => localStorage.getItem(ORG_KEY),
  set: (url: string | null): void => { if (url) localStorage.setItem(ORG_KEY, url); else localStorage.removeItem(ORG_KEY); },
};


/**
 * The shell's trust client: `CoactosClient` over the embedded agent's CoActOS
 * layer (the same client the phone runs). `instanceFetch` opts out of the dev
 * tunnel's browser interstitial.
 */
let engine: CoactosClient | null = null;
export function coactosClient(): CoactosClient {
  return (engine ??= new CoactosClient(shellAgentHost(), { fetch: instanceFetch }));
}

export class ShellClient {
  /** The shell's trust client (signs in and signs ceremonies — as on a phone). */
  engine(): CoactosClient { return coactosClient(); }

  client(instance: string): InstanceClient { return coactosClient().client(instance); }

  /** What a coactos://setup, coactos://join or coactos://apply link refers to, before committing. */
  async linkPreview(rawLink: string): Promise<{ kind: 'setup' | 'join' | 'apply'; instance: string; orgName: string }> {
    const link = parseCoactosLink(rawLink);
    if (link.kind === 'setup') {
      const ch = await this.client(link.instance).setupChallenge(link.token);
      return { kind: 'setup', instance: link.instance, orgName: ch.orgName };
    }
    if (link.kind === 'join') {
      const info = await this.client(link.instance).joinInfo(link.token);
      return { kind: 'join', instance: link.instance, orgName: info.orgName };
    }
    if (link.kind === 'apply') {
      const info = await this.client(link.instance).joinInfo(link.token);
      if (info.mode !== 'apply') throw new Error('That link does not ask you to apply.');
      return { kind: 'apply', instance: link.instance, orgName: info.orgName };
    }
    throw new Error(`A coactos://${link.kind} link is not how you set up or join an organization.`);
  }

  /** Sign in to an organization this identity already belongs to, and remember it. */
  async signInTo(address: string): Promise<SavedInstance> {
    const me = await this.client(address).me(await this.accessToken(address));
    instances.save({ url: address, orgName: me.org.name, role: me.isOrgAdmin ? 'founding_admin' : 'member', vtnDid: me.org.vtnDid ?? null });
    return instances.list().find((i) => i.url === address)!;
  }

  /** Submit an application to join, signing with the agent's identity. */
  async applyToJoin(rawLink: string, displayName: string): Promise<{ instance: string; orgName: string; applied: boolean }> {
    const link = parseCoactosLink(rawLink);
    if (link.kind !== 'apply') throw new Error('That link does not ask you to apply.');
    return coactosClient().applyToJoin(link.instance, link.token, displayName);
  }

  /** Set up or join an organization, signing with the agent's identity. */
  async useLink(rawLink: string, displayName: string): Promise<{ instance: string; orgName: string; role: 'founding_admin' | 'member'; vtnDid: string | null }> {
    const out = await coactosClient().useLink(rawLink, displayName);
    // Remember the organization's VTN: Spaces founded through it are VTCs inside it.
    let vtnDid: string | null = null;
    try {
      const me = await this.client(out.instance).me(await this.accessToken(out.instance));
      vtnDid = me.org.vtnDid ?? null;
    } catch { /* the VTN is informational here */ }
    return { instance: out.instance, orgName: out.orgName, role: out.role, vtnDid };
  }

  /** A bearer token for this instance (the client signs a login challenge). */
  accessToken(instance: string): Promise<string> { return coactosClient().accessToken(instance); }

  forgetTokens(): void { coactosClient().forgetTokens(); }
}

let shell: ShellClient | null = null;
export function shellClient(): ShellClient { shell ??= new ShellClient(); return shell; }