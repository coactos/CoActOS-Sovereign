/**
 * PersonalSpace client for the device shell (P3a).
 *
 * Talks to the embedded agent's CoActOS app DB over the bridge (`app.*` ops,
 * `device-shell/www/nodejs/app.js`). Device only — the app DB lives in the agent,
 * never in the browser. See docs/plan.md §6–§7.
 */
import { request } from './agent';

export interface Space {
  uuid: string; kind: 'personal' | 'group'; name: string;
  instance: string | null; vtcDid: string | null; createdAt: number; updatedAt: number;
}
export interface Asset {
  uuid: string; spaceUuid: string; kind: 'file' | 'external' | 'native'; name: string;
  contentRef: string; contentDigest: string | null; mime: string | null; size: number | null;
  attestationUuid: string | null; status: 'active' | 'archived' | 'deleted';
  /** How the content is bound: `reference` (may change) or `pinned` (bound to a digest). */
  binding: 'reference' | 'pinned';
  /** The current version (1 at creation; each change is a new version). */
  version: number;
  createdAt: number; updatedAt: number;
}
/** One version in an asset's chain (D-21). */
export interface AssetVersion {
  uuid: string; assetUuid: string; version: number; contentRef: string; contentDigest: string | null;
  binding: 'reference' | 'pinned'; attestationUuid: string | null; note: string | null; createdAt: number;
}
export interface AssetPermission {
  uuid: string; assetUuid: string; subjectKind: 'connection' | 'space'; subjectRef: string;
  grantedAt: number; revokedAt: number | null;
}
export interface Summary { spaces: number; assets: number; shared: number }

export const personalSpace = {
  summary: () => request<Summary>('app.summary', {}),
  space: () => request<Space | null>('app.personalSpace', {}),
  listAssets: () => request<Asset[]>('app.asset.list', {}),
  createAsset: (input: { kind: Asset['kind']; name: string; contentRef: string; mime?: string | null; contentDigest?: string | null; binding?: Asset['binding'] }) =>
    request<Asset>('app.asset.create', input),
  /** The asset's version chain (oldest first). */
  versions: (uuid: string) => request<AssetVersion[]>('app.asset.versions', { uuid }),
  /**
   * Record a new version: the content changed, so a new link in the chain
   * supersedes the old one (D-21). Omitted fields keep their previous value.
   */
  addVersion: (uuid: string, input: { contentRef?: string; contentDigest?: string | null; binding?: Asset['binding']; note?: string | null }) =>
    request<AssetVersion>('app.asset.addVersion', { uuid, ...input }),
  setStatus: (uuid: string, status: Asset['status']) =>
    request<void>('app.asset.setStatus', { uuid, status }),
  grant: (uuid: string, subjectKind: AssetPermission['subjectKind'], subjectRef: string) =>
    request<AssetPermission>('app.asset.grant', { uuid, subjectKind, subjectRef }),
  revoke: (uuid: string, subjectKind: AssetPermission['subjectKind'], subjectRef: string) =>
    request<void>('app.asset.revoke', { uuid, subjectKind, subjectRef }),
  permissions: (uuid: string) => request<AssetPermission[]>('app.asset.permissions', { uuid }),
  shared: () => request<Asset[]>('app.asset.shared', {}),
  /**
   * Attest an asset: a **self-issued** signature credential (VSC) over the asset's
   * descriptor, signed by the person's own VTA context key. No community, no
   * membership — this is the person attesting their own asset (D-20).
   */
  attest: (uuid: string) => request<{ attestationUuid: string | null; signedDigest: string | null }>('app.asset.attest', { uuid }),
};
