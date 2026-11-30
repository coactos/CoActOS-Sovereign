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

/** Open (once) the CoActOS app DB under the agent's data home. */
export function openAppDb(home) {
  storePromise ??= (async () => {
    const { AppStore, SqliteDataSource } = await import('./vta.bundle.mjs');
    mkdirSync(join(home, 'trust-apps', 'coactos'), { recursive: true });
    const db = new SqliteDataSource(join(home, 'trust-apps', 'coactos', 'coactos.db'));
    return AppStore.open(db);
  })();
  return storePromise;
}

/** One bridge op per `AppStore` method. */
export function registerAppOps(channel, run, send, getStore) {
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
    contentDigest: p.contentDigest ?? null, mime: p.mime ?? null, size: p.size ?? null,
  }));
  aon('app.asset.setStatus', (s, p) => s.setAssetStatus(String(p.uuid ?? ''), p.status));
  aon('app.asset.setAttestation', (s, p) => s.setAssetAttestation(String(p.uuid ?? ''), String(p.attestationUuid ?? ''), p.contentDigest ?? null));
  aon('app.asset.grant', (s, p) => s.grant(String(p.uuid ?? ''), p.subjectKind, String(p.subjectRef ?? '')));
  aon('app.asset.revoke', (s, p) => s.revoke(String(p.uuid ?? ''), p.subjectKind, String(p.subjectRef ?? '')));
  aon('app.asset.permissions', (s, p) => s.listPermissions(String(p.uuid ?? '')));
  aon('app.asset.shared', (s) => s.sharedAssets());

  // Join requests (petitions) — decided by the Space's rules, *not* invitations.
  aon('app.join.policy', (s, p) => s.joinPolicy(String(p.spaceUuid ?? '')));
  aon('app.join.setPolicy', (s, p) => s.setJoinPolicy(String(p.spaceUuid ?? ''), { publicJoin: p.publicJoin, approvalsNeeded: p.approvalsNeeded }));
  aon('app.join.request', (s, p) => s.requestToJoin({
    spaceUuid: String(p.spaceUuid ?? ''), requesterDid: String(p.requesterDid ?? ''),
    requesterName: p.requesterName ?? null, message: p.message ?? null,
  }));
  aon('app.join.list', (s, p) => s.listJoinRequests(String(p.spaceUuid ?? ''), p.status ?? 'pending'));
  aon('app.join.approve', (s, p) => s.approveJoin(String(p.uuid ?? ''), String(p.memberDid ?? '')));
  aon('app.join.decline', (s, p) => s.declineJoin(String(p.uuid ?? '')));
  aon('app.join.withdraw', (s, p) => s.withdrawJoin(String(p.uuid ?? '')));
}
