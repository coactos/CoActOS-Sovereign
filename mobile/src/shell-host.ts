/**
 * Path A bridge (S3): the shell's embedded Node agent presented to the app as the
 * `AgentHost` that `client-core`'s `CoactosClient` is written against.
 *
 * `AgentHost` is declared in `@coactos/vta-core/identity/vta-layer.ts`; the phone
 * implements it with `EmbeddedVtaLayer`. Inside the shell the *agent* implements it
 * (the `vta.*` ops in `device-shell/www/nodejs/index.js`), reusing vta-core's own
 * primitives (context-key derivation, credential builders) so the agent and the
 * phone stay byte-compatible — the P2P Trust Stack keeps the identity, the app
 * never holds key material for anything it does not already do on a phone.
 *
 * Every method is one request/response op over the Capacitor bridge.
 */
import type {
  AgentHost,
  AgentKeys,
  AppContextBundle,
  CompleteRelationshipInput,
  DtgCredentialVc,
  DeviceDelegationRequest,
  HandshakeMessage,
  HeldCredential,
  HeldRelationship,
  RotationLogEntry,
  SelfAttestationRequest,
  SignatureRequest,
  SignedHandshake,
  VerifiedSignature,
  VtaSummary,
} from '@coactos/vta-core';
import { decodeRotationLogEntry } from '@coactos/vta-core';
import type { ChatStore } from '@coactos/client-core';
import { request } from './agent';

/** base64 → bytes (the bridge is JSON; key material crosses as base64). */
const unb64 = (s: string): Uint8Array => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
/** bytes → base64, for the same reason. */
const encodeKey = (u: Uint8Array): string => {
  let s = '';
  for (const b of u) s += String.fromCharCode(b);
  return btoa(s);
};

/**
 * ngrok's free tier shows a browser interstitial to requests that look like a
 * browser — and the shell's WKWebView `fetch` sends a Safari User-Agent, so ngrok
 * would hand back HTML where we expect JSON. This header opts out; servers that
 * aren't ngrok ignore it. Passed to `CoactosClient` so every instance call carries it.
 */
export const instanceFetch: typeof globalThis.fetch = (input, init) => {
  const headers = new Headers(init?.headers);
  if (!headers.has('ngrok-skip-browser-warning')) headers.set('ngrok-skip-browser-warning', 'true');
  return globalThis.fetch(input, { ...init, headers });
};

interface WireBundle {
  contextId: string;
  vtaDid: string;
  signingKeyPair: { secretKey: string; publicKey: string };
  agreementKeyPair: { secretKey: string; publicKey: string };
  delegation: DtgCredentialVc;
}
const unbundle = (b: WireBundle): AppContextBundle => ({
  contextId: b.contextId,
  vtaDid: b.vtaDid,
  signingKeyPair: { secretKey: unb64(b.signingKeyPair.secretKey), publicKey: unb64(b.signingKeyPair.publicKey) },
  agreementKeyPair: { secretKey: unb64(b.agreementKeyPair.secretKey), publicKey: unb64(b.agreementKeyPair.publicKey) },
  delegation: b.delegation,
});

/** An AI agent this person runs with their own AI tool. Its keys come from the person's, inside the embedded agent. */
export async function shellAgentKeys(label: string, known?: { did: string; log: string[] }): Promise<AgentKeys> {
  const at = { label, known: await request<{ did: string; log: string[] }>('agent.open', { label, known }) };
  return {
    rotationLog: async () => at.known.log.map((e) => decodeRotationLogEntry(unb64(e))),
    provisionContext: async (contextId) => unbundle(await request<WireBundle>('agent.provisionContext', { ...at, contextId })),
    saveMembershipCredential: (vc, status) => request('agent.saveCredential', { ...at, vc, status }),
    signArtifact: (contextId, req) => request('agent.signArtifact', { ...at, contextId, request: req }),
  };
}

export class ShellAgentHost implements AgentHost {
  getVta(): Promise<VtaSummary | null> {
    return request('vta.get', {});
  }

  /** The rotation log (did:scid:vh) in wire form — the agent base64-encodes the entries. */
  async rotationLog(): Promise<RotationLogEntry[]> {
    const entries = await request<string[]>('vta.rotationLog', {});
    return entries.map((b) => decodeRotationLogEntry(unb64(b)));
  }

  /**
   * The 24-word recovery phrase. The agent runs the same `vta-core` layer a phone runs, so
   * this returns the same words a phone would — it was simply never wired to the bridge
   * (the recovery screen threw `exportSeedPhrase is not a function` for want of one line).
   */
  exportSeedPhrase(): Promise<string> {
    return request('vta.exportSeedPhrase', {});
  }

  async provisionContext(contextId: string): Promise<AppContextBundle> {
    return unbundle(await request<WireBundle>('vta.provisionContext', { contextId }));
  }

  saveMembershipCredential(vc: DtgCredentialVc, status: 'issued' | 'revoked'): Promise<HeldCredential> {
    return request('vta.saveCredential', { vc, status });
  }

  listCredentials(): Promise<HeldCredential[]> {
    return request('vta.listCredentials', {});
  }

  signArtifact(contextId: string, req: SignatureRequest): Promise<DtgCredentialVc> {
    return request('vta.signArtifact', { contextId, request: req });
  }

  /** Attest an artifact of the person's own (a personal asset): self-issued. */
  attestArtifact(request0: SelfAttestationRequest): Promise<DtgCredentialVc> {
    return request('vta.attestArtifact', { request: request0 });
  }

  /** Delegate a device's own keys (a browser) to this VTA for the app context. */
  delegateDeviceKeys(input: DeviceDelegationRequest): Promise<DtgCredentialVc> {
    return request('vta.delegateDevice', {
      contextId: input.contextId,
      signingPublicKey: encodeKey(input.signingPublicKey),
      agreementPublicKey: encodeKey(input.agreementPublicKey),
      validUntil: input.validUntil,
      ...(input.purposes ? { purposes: input.purposes } : {}),
    });
  }

  keepSignature(vc: DtgCredentialVc, signerRotationLog: string[]): Promise<VerifiedSignature> {
    return request('vta.keepSignature', { vc, signerRotationLog });
  }

  listSignatures(artifactId?: string): Promise<Array<{ uuid: string; status: string; vc: DtgCredentialVc }>> {
    return request('vta.listSignatures', { artifactId });
  }

  signRelationshipMessage(message: Omit<HandshakeMessage, 'from' | 'rootKeyVersion' | 'at'>): Promise<SignedHandshake> {
    return request('vta.signRelationshipMessage', { message });
  }

  completeRelationship(input: CompleteRelationshipInput): Promise<DtgCredentialVc> {
    return request('vta.completeRelationship', { input });
  }

  keepPeerVrc(vc: DtgCredentialVc, issuerRotationLog: string[]): Promise<void> {
    return request('vta.keepPeerVrc', { vc, issuerRotationLog });
  }

  listRelationships(): Promise<HeldRelationship[]> {
    return request('vta.listRelationships', {});
  }

  removeRelationship(peerDid: string): Promise<void> {
    return request('vta.removeRelationship', { peerDid });
  }
}

let host: ShellAgentHost | null = null;
export function shellAgentHost(): ShellAgentHost {
  host ??= new ShellAgentHost();
  return host;
}

/** Chat state for one organization, kept in the shell's localStorage (no expo-sqlite). */
export function shellChatStore(instance: string): ChatStore {
  const key = (k: string) => `coactos-shell:chat:${instance}:${k}`;
  return {
    get: async (k) => { try { return localStorage.getItem(key(k)); } catch { return null; } },
    set: async (k, v) => { try { localStorage.setItem(key(k), v); } catch { /* ignore */ } },
  };
}

