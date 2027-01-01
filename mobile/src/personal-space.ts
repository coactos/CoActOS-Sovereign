/**
 * PersonalSpace client for the device shell (P3a).
 *
 * Talks to the embedded agent's CoActOS app DB over the bridge (`app.*` ops,
 * `device-shell/www/nodejs/app.js`). Device only — the app DB lives in the agent,
 * never in the browser. See docs/plan.md §6–§7.
 */
import type { DocumentType, SharedSkill, SkillLevel, SkillSnapshot } from '@coactos/client-core';
import type { DocumentToImport } from './document-import';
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
  rename: (uuid: string, name: string) => request<void>('app.asset.rename', { uuid, name }),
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

/** One of the person's own skills. `hiddenFrom` lists the organizations (instance URLs) that may not see it. */
export interface Skill extends SharedSkill { createdAt: number; updatedAt: number; hiddenFrom: string[] }
export interface SkillInput { name: string; description?: string; category?: string; mastery: SkillLevel }
export interface SkillSyncState {
  revision: number;
  orgs: Array<{ org: string; revision: number; syncedAt: number | null; error: string | null }>;
}
/** A level an organization has on record for the person. */
export interface SkillOffer extends SkillInput { org: string }
export interface SkillSuggestion {
  key: string; name: string; description: string; category: string; mastery: SkillLevel; levels: SkillLevel[]; current: SkillLevel | null;
}

/** The person's skills in the agent's app DB: the original of what organizations are sent. */
export const skillStore = {
  list: () => request<Skill[]>('app.skill.list', {}),
  create: (input: SkillInput) => request<Skill>('app.skill.create', { ...input }),
  update: (uuid: string, change: Partial<SkillInput>) => request<Skill>('app.skill.update', { uuid, ...change }),
  remove: (uuid: string) => request<void>('app.skill.remove', { uuid }),
  setHidden: (uuid: string, org: string, hidden: boolean) => request<void>('app.skill.setHidden', { uuid, org, hidden }),
  /** Exactly what one organization may see. */
  snapshot: (org: string) => request<SkillSnapshot>('app.skill.snapshot', { org }),
  syncState: () => request<SkillSyncState>('app.skill.syncState', {}),
  recordSync: (org: string, outcome: { revision: number } | { error: string }) => request<void>('app.skill.recordSync', { org, outcome }),
  suggest: (offers: SkillOffer[]) => request<SkillSuggestion[]>('app.skill.suggest', { offers }),
  decide: (offers: SkillOffer[], take: string[]) => request<{ added: number; raised: number }>('app.skill.decide', { offers, take }),
};

/** An AI agent the person runs with their own AI tool: one identity, wherever it works. */
export interface OwnAgent { did: string; label: string; log: string[]; name: string; about: string; createdAt: number }
export const ownAgentStore = {
  list: () => request<OwnAgent[]>('app.ownAgent.list', {}),
  save: (agent: Omit<OwnAgent, 'createdAt'>) => request<OwnAgent>('app.ownAgent.save', { agent }),
  remove: (did: string) => request<void>('app.ownAgent.remove', { did }),
};

/** Where one organization stands with the profile chosen for it. It is up to date once `accepted` reaches `revision`. */
export interface ProfileSyncState { org: string; revision: number; accepted: number; syncedAt: number | null; error: string | null }

/** Which of the person's profiles each organization gets. No entry means the default one. */
export const profileChoice = {
  list: () => request<Array<{ org: string; profileUuid: string }>>('app.profile.choices', {}),
  /** Null goes back to the default. */
  choose: (org: string, profileUuid: string | null) => request<void>('app.profile.choose', { org, profileUuid }),
  prepare: (org: string, content: string) => request<ProfileSyncState>('app.profile.prepare', { org, content }),
  recordSync: (org: string, outcome: { revision: number } | { error: string }) => request<void>('app.profile.recordSync', { org, outcome }),
  syncState: () => request<ProfileSyncState[]>('app.profile.syncState', {}),
};

/** Set once this phone was restored. `settled` lists the organizations that may be sent things again. */
export interface RestoreState {
  source: 'words' | 'backup' | 'phone'; restoredAt: number; backupAt: number | null; skillRevision: number;
  orgs: unknown[] | null; settled: string[];
}
export const restoredData = {
  state: () => request<RestoreState | null>('app.restore.state', {}),
  orgsTaken: () => request<void>('app.restore.orgsTaken', {}),
  settle: (org: string, held: { skillRevision: number; skills: SkillInput[]; profileRevision: number }, choice: 'same' | 'theirs' | 'mine') =>
    request<void>('app.restore.settle', { org, held, choice }),
};

export interface OwnDocumentSummary {
  uuid: string; title: string; description: string; docType: DocumentType; tags: string[];
  version: number; createdAt: number; updatedAt: number;
}
export interface OwnDocument extends OwnDocumentSummary { content: string }
export interface OwnDocumentEvent { id: number; kind: 'created' | 'updated' | 'imported'; at: number; note: string }
export interface OwnDocumentInput { title: string; description?: string; content?: string; docType?: DocumentType; tags?: string[] }

export type ShareKind = 'link' | 'document';
/** `waiting`: not there yet. `changed`: the original has changed since. `removing`: still to be taken back. `removed`: taken away by someone there. */
export type ShareStatus = 'waiting' | 'shared' | 'changed' | 'removing' | 'removed';
/** A copy of a link or document of the person's in a Space, team or project. */
export interface ItemShare {
  id: string; kind: ShareKind; itemUuid: string; org: string; groupId: string; groupName: string;
  remoteId: string | null; status: ShareStatus; error: string | null; sharedAt: number;
}
export type ShareContent = { mark: string } & (
  | { kind: 'link'; link: { name: string; kind: Asset['kind']; contentRef: string; contentDigest: string | null; mime: string | null } }
  | { kind: 'document'; document: Required<OwnDocumentInput> });
/** `uuid`, because `id` is what the bridge calls the request itself. */
export const shareStore = {
  list: () => request<ItemShare[]>('app.share.list', {}),
  add: (share: Pick<ItemShare, 'kind' | 'itemUuid' | 'org' | 'groupId' | 'groupName'>) => request<ItemShare>('app.share.add', { share }),
  content: (id: string) => request<ShareContent>('app.share.content', { uuid: id }),
  record: (id: string, outcome: { remoteId: string; mark: string } | { error: string } | 'removed' | 'gone') => request<void>('app.share.record', { uuid: id, outcome }),
  takeBack: (id: string) => request<void>('app.share.takeBack', { uuid: id }),
  forget: (org: string) => request<void>('app.share.forget', { org }),
};

/** The person's own documents. They exist only in this phone's app DB. */
export const documentStore = {
  list: () => request<OwnDocumentSummary[]>('app.document.list', {}),
  get: (uuid: string) => request<{ document: OwnDocument; events: OwnDocumentEvent[] }>('app.document.get', { uuid }),
  create: (input: OwnDocumentInput) => request<OwnDocument>('app.document.create', { input }),
  update: (uuid: string, change: Partial<OwnDocumentInput>) => request<OwnDocument>('app.document.update', { uuid, change }),
  remove: (uuid: string) => request<void>('app.document.remove', { uuid }),
  imported: (org: string) => request<Array<{ sourceId: string; uuid: string }>>('app.document.imported', { org }),
  import: (org: string, document: DocumentToImport) => request<{ uuid: string; added: boolean }>('app.document.import', { org, document }),
};
