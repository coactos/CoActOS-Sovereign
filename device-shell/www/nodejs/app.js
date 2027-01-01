/**
 * CoActOS app data layer inside the embedded agent (P3a).
 *
 * The device's PersonalSpace (and, later, its group-Space replicas) live in a SQLite
 * **app DB**, separate from the stack trust DB and associated to it by UUID/DID only
 * (docs/plan.md §6). `@coactos/app-core` (bundled into `vta.bundle.mjs`) owns the
 * schema and rules; this module is the thin bridge surface the WebView drives
 * (mirrors `mobile/src/personal-space.ts`).
 */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

let storePromise = null;
let openDb = null;

/** The app context whose key signs (CoActOS is one context on the person's VTA). */
const APP_CONTEXT_ID = 'coactos';

/** Open (once) the CoActOS app DB under the agent's data home. */
export function openAppDb(home) {
  storePromise ??= (async () => {
    const { AppStore, SqliteDataSource } = await import('./vta.bundle.mjs');
    mkdirSync(join(home, 'trust-apps', 'coactos'), { recursive: true });
    openDb = new SqliteDataSource(join(home, 'trust-apps', 'coactos', 'coactos.db'));
    return AppStore.open(openDb);
  })();
  return storePromise;
}

/** Let go of the app database's file, so that a restore can put another in its place. */
export async function closeAppDb() {
  await storePromise?.catch(() => { /* it never opened */ });
  storePromise = null;
  const db = openDb;
  openDb = null;
  if (db) await db.close();
}

/** One bridge op per `AppStore` method. */
export function registerAppOps(channel, run, send, getStore, getLayer) {
  const aon = (op, fn) => channel.on(op, (...args) => {
    const { id, ...p } = args[0] ?? {};
    run(op, async () => {
      try { send(op, { id, ok: true, result: await fn(await getStore(), p) }); }
      catch (e) { send(op, { id, ok: false, error: String((e && e.message) || e) }); }
    });
  });

  aon('app.summary', (s) => s.summary());
  aon('app.personalSpace', (s) => s.personalSpace());
  aon('app.space.list', (s) => s.listSpaces());
  aon('app.asset.list', (s, p) => s.listAssets(p.spaceUuid));
  aon('app.asset.create', (s, p) => s.createAsset({
    spaceUuid: p.spaceUuid, kind: p.kind, name: String(p.name ?? ''), contentRef: String(p.contentRef ?? ''),
    contentDigest: p.contentDigest ?? null, mime: p.mime ?? null, size: p.size ?? null, binding: p.binding,
  }));
  aon('app.asset.rename', (s, p) => s.renameAsset(String(p.uuid ?? ''), String(p.name ?? '')));
  aon('app.asset.setStatus', (s, p) => s.setAssetStatus(String(p.uuid ?? ''), p.status));
  aon('app.asset.setAttestation', (s, p) => s.setAssetAttestation(String(p.uuid ?? ''), String(p.attestationUuid ?? ''), p.contentDigest ?? null));
  aon('app.asset.grant', (s, p) => s.grant(String(p.uuid ?? ''), p.subjectKind, String(p.subjectRef ?? '')));
  aon('app.asset.revoke', (s, p) => s.revoke(String(p.uuid ?? ''), p.subjectKind, String(p.subjectRef ?? '')));
  aon('app.asset.permissions', (s, p) => s.listPermissions(String(p.uuid ?? '')));
  aon('app.asset.shared', (s) => s.sharedAssets());

  // The person's own skills, who may see them, and what each organization has been sent.
  aon('app.skill.list', (s) => s.listSkills());
  aon('app.skill.create', (s, p) => s.createSkill({ name: p.name, description: p.description, category: p.category, mastery: p.mastery }));
  aon('app.skill.update', (s, p) => s.updateSkill(String(p.uuid ?? ''), { name: p.name, description: p.description, category: p.category, mastery: p.mastery }));
  aon('app.skill.remove', (s, p) => s.removeSkill(String(p.uuid ?? '')));
  aon('app.skill.setHidden', (s, p) => s.setSkillHidden(String(p.uuid ?? ''), String(p.org ?? ''), p.hidden === true));
  aon('app.skill.snapshot', (s, p) => s.skillSnapshot(String(p.org ?? '')));
  aon('app.skill.syncState', (s) => s.skillSyncState());
  aon('app.skill.recordSync', (s, p) => s.recordSkillSync(String(p.org ?? ''), p.outcome));
  aon('app.skill.suggest', (s, p) => s.suggestSkills(p.offers));
  aon('app.skill.decide', (s, p) => s.decideSkillOffers(p.offers, p.take));

  // After a restore: what still has to be settled with each organization.
  aon('app.restore.state', (s) => s.restoreState());
  aon('app.restore.orgsTaken', (s) => s.restoredOrgsTaken());
  aon('app.restore.settle', (s, p) => s.settleRestoredOrg(String(p.org ?? ''), p.held, p.choice));

  // The person's own documents, and copying in the ones a server still holds.
  aon('app.document.list', (s) => s.listDocuments());
  aon('app.document.get', (s, p) => s.getDocument(String(p.uuid ?? '')));
  aon('app.document.create', (s, p) => s.createDocument(p.input));
  aon('app.document.update', (s, p) => s.updateDocument(String(p.uuid ?? ''), p.change));
  aon('app.document.remove', (s, p) => s.removeDocument(String(p.uuid ?? '')));
  aon('app.document.imported', (s, p) => s.importedDocuments(String(p.org ?? '')));
  aon('app.document.import', (s, p) => s.importDocument(String(p.org ?? ''), p.document));

  // Which Spaces have a copy of a link or document.
  aon('app.share.list', (s) => s.listShares());
  aon('app.share.add', (s, p) => s.addShare(p.share));
  aon('app.share.content', (s, p) => s.shareContent(String(p.uuid ?? '')));
  aon('app.share.record', (s, p) => s.recordShare(String(p.uuid ?? ''), p.outcome));
  aon('app.share.takeBack', (s, p) => s.takeBackShare(String(p.uuid ?? '')));
  aon('app.share.forget', (s, p) => s.forgetShares(String(p.org ?? '')));

  // The person's own AI agents.
  aon('app.ownAgent.list', (s) => s.listOwnAgents());
  aon('app.ownAgent.save', (s, p) => s.saveOwnAgent(p.agent));
  aon('app.ownAgent.remove', (s, p) => s.removeOwnAgent(String(p.did ?? '')));

  // Which profile each organization gets, and whether it has it.
  aon('app.profile.choices', (s) => s.profileChoices());
  aon('app.profile.choose', (s, p) => s.chooseProfile(String(p.org ?? ''), p.profileUuid ? String(p.profileUuid) : null));
  aon('app.profile.prepare', (s, p) => s.prepareProfile(String(p.org ?? ''), p.content));
  aon('app.profile.recordSync', (s, p) => s.recordProfileSync(String(p.org ?? ''), p.outcome));
  aon('app.profile.syncState', (s) => s.profileSyncState());

  // How the content is bound, and the version chain (D-21). Absent fields are left
  // alone, so `contentDigest: null` clears a digest while omitting it keeps it.
  aon('app.asset.versions', (s, p) => s.listAssetVersions(String(p.uuid ?? '')));
  aon('app.asset.addVersion', (s, p) => {
    const input = {};
    if (p.contentRef !== undefined) input.contentRef = String(p.contentRef);
    if (p.contentDigest !== undefined) input.contentDigest = p.contentDigest === null ? null : String(p.contentDigest);
    if (p.binding !== undefined) input.binding = String(p.binding);
    if (p.note !== undefined) input.note = p.note === null ? null : String(p.note);
    return s.addAssetVersion(String(p.uuid ?? ''), input);
  });

  /**
   * Attest an asset: a **self-issued** Signature Credential (VSC) over the asset's
   * descriptor, signed with the person's own context key (`vta.attestArtifact` — no
   * community, no membership needed). The asset keeps the credential's uuid and the
   * digest that was signed.
   */
  aon('app.asset.attest', async (s, p) => {
    const asset = await s.getAsset(String(p.uuid ?? ''));
    if (!asset) throw new Error(`no such asset: ${p.uuid}`);
    const layer = await getLayer();
    const artifactId = `urn:coactos:asset:${asset.uuid}`;
    const artifact = {
      uuid: asset.uuid, kind: asset.kind, name: asset.name, contentRef: asset.contentRef,
      contentDigest: asset.contentDigest ?? null, mime: asset.mime ?? null, size: asset.size ?? null,
    };
    const vc = await layer.attestArtifact({ contextId: APP_CONTEXT_ID, artifactId, artifact, artifactType: 'coactos:asset' });
    const stored = (await layer.listSignatures(artifactId)).at(-1);
    const signedDigest = vc?.credentialSubject?.signedDigest ?? asset.contentDigest ?? null;
    await s.setAssetAttestation(asset.uuid, String(stored?.uuid ?? ''), signedDigest);
    return { attestationUuid: stored?.uuid ?? null, signedDigest };
  });

  // Join requests (petitions) — the Space's rules decide, *not* invitations. The
  // device keeps a mirror: it records petitions and endorsements, never the rule
  // (whether the Space takes petitions, and how many endorsements suffice, is the
  // Space's governance — D-16).
  aon('app.join.request', (s, p) => s.requestToJoin({
    spaceUuid: String(p.spaceUuid ?? ''), requesterDid: String(p.requesterDid ?? ''),
    requesterName: p.requesterName ?? null, message: p.message ?? null,
  }));
  aon('app.join.list', (s, p) => s.listJoinRequests(String(p.spaceUuid ?? ''), p.status ?? 'pending'));
  aon('app.join.endorse', (s, p) => s.endorseJoin(
    String(p.uuid ?? ''), String(p.memberDid ?? ''), typeof p.threshold === 'number' ? p.threshold : undefined,
  ));
  aon('app.join.decline', (s, p) => s.declineJoin(String(p.uuid ?? '')));
  aon('app.join.withdraw', (s, p) => s.withdrawJoin(String(p.uuid ?? '')));

  // A Space's replicated records (P11/D-31). The carrier (a hub, a peer) is not trusted:
  // the Space's own proof is in the payload, so the agent verifies it here and the store
  // keeps the declared subset — and only ever moves forward. A record set the device does
  // not keep is reported back rather than stored.
  aon('app.space.applyRecords', async (s, p) => {
    const { verifySpaceRecords } = await import('./vta.bundle.mjs');
    const expected = typeof p.expectedSignerKey === 'string' && p.expectedSignerKey
      ? { expectedSignerKey: new Uint8Array(Buffer.from(p.expectedSignerKey, 'base64')) }
      : {};
    return s.applySpaceMirror(verifySpaceRecords(p.records, expected), p.source ? { source: String(p.source) } : {});
  });
  /** A Space's rules and roster as of the last snapshot applied on this device. */
  aon('app.space.mirror', (s, p) => s.spaceMirror(String(p.did ?? '')));
}
