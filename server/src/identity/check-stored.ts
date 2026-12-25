/**
 * Check the identities an instance already holds as strictly as a new one is checked:
 * every member's stored rotation log and CoActOS access, and every pending application.
 * Reads only, so it is safe while the server runs.
 */
import { DatabaseSync } from 'node:sqlite';
import { delegationRootKeyVersion, encodeRotationLogEntry, extractEd25519PublicKey, verifyContextDelegation, verifyVtaLog } from '@coactos/vta-core';
import type { DataSource } from '@p2p-trust-stack/core/db/data-source.js';
import { CONTEXT_ID } from '@coactos/client-core/protocol';
import { storedLog } from './member-identity.js';

export interface StoredIdentityProblem { kind: 'member' | 'application'; name: string; did: string; reason: string }
export interface StoredIdentityReport { members: number; applications: number; problems: StoredIdentityProblem[] }

/** The identity must be the log's own, and the access must be signed by a key in that log. An expired one is no problem here. */
function check(did: string, rotationLog: unknown, delegation: unknown, signingKey?: Uint8Array): void {
  const { log } = verifyVtaLog(did, rotationLog);
  if (delegation === null) return;
  const version = delegationRootKeyVersion(delegation);
  const entry = log.find((e) => e.version === version);
  if (!entry) throw new Error(`the CoActOS access names key version ${version}, which is not in the log`);
  const from = Math.floor(Date.parse(String((delegation as { validFrom?: unknown }).validFrom)) / 1000);
  const d = verifyContextDelegation(delegation, { vtaDid: did, rootPublicKey: extractEd25519PublicKey(entry.didDocument), contextId: CONTEXT_ID, now: from });
  if (signingKey && Buffer.compare(signingKey, d.signingPublicKey) !== 0) throw new Error('the sign-in key is not the one the identity delegated');
}

export async function checkStoredIdentities(app: DatabaseSync, trust: Pick<DataSource, 'all' | 'get'>): Promise<StoredIdentityReport> {
  const problems: StoredIdentityProblem[] = [];
  const attempt = async (who: Omit<StoredIdentityProblem, 'reason'>, run: () => void | Promise<void>) => {
    try { await run(); } catch (err) { problems.push({ ...who, reason: (err as Error).message }); }
  };
  const json = (v: unknown) => (typeof v === 'string' ? JSON.parse(v) as unknown : null);

  const members = app.prepare(
    `SELECT m.did, m.display_name AS name, c.delegation, c.signing_public_key AS key
       FROM members m LEFT JOIN member_contexts c USING (identity_uuid) ORDER BY m.display_name`,
  ).all() as Array<{ did: string; name: string; delegation: string | null; key: Uint8Array | null }>;
  for (const m of members) {
    await attempt({ kind: 'member', name: m.name, did: m.did }, async () => {
      const log = (await storedLog(trust as DataSource, m.did)).map((e) => Buffer.from(encodeRotationLogEntry(e)).toString('base64'));
      if (!log.length) throw new Error('no rotation log is stored');
      check(m.did, log, json(m.delegation), m.key ?? undefined);
    });
  }

  const applications = app.prepare(
    `SELECT requester_did AS did, requester_name AS name, rotation_log, delegation
       FROM org_join_requests WHERE status = 'pending' ORDER BY requester_name`,
  ).all() as Array<{ did: string; name: string; rotation_log: string; delegation: string | null }>;
  for (const a of applications) {
    await attempt({ kind: 'application', name: a.name, did: a.did }, () => check(a.did, json(a.rotation_log), json(a.delegation)));
  }
  return { members: members.length, applications: applications.length, problems };
}

export async function checkStoredIdentityFiles(appFile: string, trustFile: string): Promise<StoredIdentityReport> {
  const app = new DatabaseSync(appFile, { readOnly: true });
  const trust = new DatabaseSync(trustFile, { readOnly: true });
  try {
    return await checkStoredIdentities(app, {
      all: async <T>(sql: string, ...params: unknown[]) => trust.prepare(sql).all(...(params as never[])) as T[],
      get: async <T>(sql: string, ...params: unknown[]) => (trust.prepare(sql).get(...(params as never[])) as T | undefined) ?? null,
    });
  } finally { app.close(); trust.close(); }
}

export function describeReport(r: StoredIdentityReport): string {
  return [
    `[identities] checked ${r.members} member(s) and ${r.applications} pending application(s)`,
    ...r.problems.map((p) => `[identities] PROBLEM ${p.kind} "${p.name}" ${p.did}: ${p.reason}`),
    r.problems.length ? `[identities] ${r.problems.length} problem(s) found. Nothing was changed.` : '[identities] no problems found',
  ].join('\n');
}
