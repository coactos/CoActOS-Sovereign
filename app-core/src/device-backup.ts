/**
 * Backing this phone up to one encrypted file, and putting an identity back on a phone
 * that has none: from such a file, or from the 24 words and the identity's public log.
 *
 * A restore is built and checked beside the real files, then swapped in with the trust
 * database last. That database is what says "there is an identity here", so until it is
 * in place the phone still counts as new, and an interrupted restore is undone at the
 * next start (`recoverInterruptedRestore`). Restoring over an identity is refused.
 *
 * Runs in the embedded agent only (Node). The words and the seed are never logged and
 * never part of an error message.
 */
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { SqliteDataSource } from '@p2p-trust-stack/core/db/sqlite-data-source.js';
import { sha256, signEd25519 } from '@p2p-trust-stack/core/crypto/primitives.js';
import type { RotationLogEntry } from '@p2p-trust-stack/core/did/rotation-types.js';
import {
  BackupFileError, EmbeddedVtaLayer, ROOT_SEED_KEY, TRUST_SCHEMA_VERSION, checkBackupFile, decodeRotationLogEntry, encodeRotationLogEntry,
  openBackup, requireSeedControls, rotationKeyPair, seedFromMnemonic, type SecretStore,
} from '@coactos/vta-core';
import { APP_SCHEMA_VERSION } from './migrations.js';
import { holdsKey } from './key-vault.js';
import { AppStore } from './store.js';

export interface BackupProfile {
  id: string; label: string; purpose: string | null; visibility: string; isDefault: boolean;
  claims: Array<{ claimKey: string; claimValue: string | null; disclosure: string }>;
}

/** The trust stack's own profile functions, as far as they are used here. */
export interface ProfilesPort {
  list(): Promise<Array<{ uuid: string; label: string; purpose: string | null; visibility: string; isDefault: boolean }>>;
  claims(profileUuid: string): Promise<Array<{ claimKey: string; claimValue: string | null; disclosure: string }>>;
  create(input: { label: string; purpose?: string; visibility?: string }): Promise<{ uuid: string }>;
  update(uuid: string, input: { setDefault?: boolean }): Promise<unknown>;
  remove(uuid: string): Promise<unknown>;
  addClaim(input: { profileUuid: string; claimKey: string; claimValue?: string | null; disclosure?: string }): Promise<unknown>;
}

/** The trust stack's agent on this phone. It keeps an identity of its own, which it cannot export, so a restored phone gets a new one. */
export interface StackPort {
  exists(name: string): Promise<boolean>;
  /** Create the agent, or unlock it if it exists, and start it. */
  open(name: string, passphrase: string): Promise<ProfilesPort>;
  close(): Promise<void>;
  remove(name: string): Promise<void>;
}

export interface RestoreDeps {
  home: string;
  stack: StackPort;
  /** The phone's live stores. `closeStores` lets go of both files; the next call opens them again. */
  layer(): Promise<EmbeddedVtaLayer>;
  store(): Promise<AppStore>;
  closeStores(): Promise<void>;
  /** The file with the key, locked with the passphrase (`KeyVault.seal`). */
  sealSecrets(passphrase: string, secrets: Record<string, string>): Promise<Uint8Array>;
  /** For tests: called after each step; throwing stands for a failure there. */
  step?(name: string): void;
}

interface Payload {
  madeAt: number; app: string; did: string; name: string; log: string[];
  schema: { trust: number; app: number }; trustDb: string; appDb: string;
  profiles: BackupProfile[]; orgs: SavedOrg[];
}
export interface SavedOrg { url: string; orgName: string; role: string; vtnDid: string | null; addedAt: number }

const TRUST_DB = 'coactos-vta.db';
const APP_DB = join('trust-apps', 'coactos', 'coactos.db');
const SECRETS = 'coactos-secrets.json';
/** Everything a swap may touch. A closed database has no -wal or -shm, but one left by a crash belongs with its file. */
const FILES = [APP_DB, `${APP_DB}-wal`, `${APP_DB}-shm`, SECRETS, TRUST_DB, `${TRUST_DB}-wal`, `${TRUST_DB}-shm`];
const STAGING = 'coactos-restore';
/** What was moved out of the way, one folder each time. The phone's own backup skips it: see device-shell/scripts/backup-exclusions.mjs. */
const BEFORE = 'coactos-before-restore';

const b64 = (u: Uint8Array) => Buffer.from(u).toString('base64');
const unb64 = (s: string) => new Uint8Array(Buffer.from(s, 'base64'));

// ── making a backup ─────────────────────────────────────────────────────────

export interface BackupInput { home: string; layer: EmbeddedVtaLayer; store: AppStore; profiles: ProfilesPort; orgs: SavedOrg[]; app: string }

const savedOrgs = (orgs: unknown): SavedOrg[] => (Array.isArray(orgs) ? orgs as SavedOrg[] : []).map((o) => ({
  url: new URL(o.url).href.replace(/\/+$/, ''), orgName: String(o.orgName ?? ''), role: o.role === 'founding_admin' ? 'founding_admin' : 'member',
  vtnDid: typeof o.vtnDid === 'string' ? o.vtnDid : null, addedAt: Number.isSafeInteger(o.addedAt) ? o.addedAt : 0,
}));

async function readProfiles(port: ProfilesPort): Promise<BackupProfile[]> {
  const out: BackupProfile[] = [];
  for (const p of await port.list()) {
    out.push({
      id: p.uuid, label: p.label, purpose: p.purpose, visibility: p.visibility, isDefault: p.isDefault,
      claims: (await port.claims(p.uuid)).map(({ claimKey, claimValue, disclosure }) => ({ claimKey, claimValue, disclosure })),
    });
  }
  return out;
}

/** A consistent copy of a database that is in use. Deleted rows are not carried along. */
async function copyOfDatabase(path: string, tmp: string): Promise<Uint8Array> {
  rmSync(tmp, { force: true });
  const db = new SqliteDataSource(path);
  try { await db.exec(`VACUUM INTO '${tmp.replaceAll("'", "''")}'`); } finally { await db.close(); }
  try { return new Uint8Array(readFileSync(tmp)); } finally { rmSync(tmp, { force: true }); }
}

async function markOf(layer: EmbeddedVtaLayer, store: AppStore, profiles: BackupProfile[], orgs: SavedOrg[]): Promise<string> {
  const people = (await layer.listRelationships()).map((r) => [r.peerDid, r.peerName, r.verified]).sort();
  const what = JSON.stringify([await store.contentMark(), people, profiles.map(({ id: _id, ...p }) => p), orgs.map((o) => o.url).sort()]);
  return Buffer.from(sha256(new TextEncoder().encode(what))).toString('hex');
}

/** The file, and what to hand to `recordBackup` once the person has saved it. */
export async function createBackup(input: BackupInput): Promise<{ file: Uint8Array; madeAt: number; mark: string }> {
  const { home, layer, store } = input;
  const vta = await layer.getVta();
  if (!vta) throw new Error('There is no identity on this phone to back up.');
  const orgs = savedOrgs(input.orgs);
  const profiles = await readProfiles(input.profiles);
  const madeAt = Date.now();
  const payload: Payload = {
    madeAt, app: input.app, did: vta.did, name: vta.name, log: (await layer.rotationLog()).map((e) => b64(encodeRotationLogEntry(e))),
    schema: { trust: TRUST_SCHEMA_VERSION, app: APP_SCHEMA_VERSION },
    trustDb: b64(await copyOfDatabase(join(home, TRUST_DB), join(home, 'coactos-backup.tmp'))),
    appDb: b64(await copyOfDatabase(join(home, APP_DB), join(home, 'coactos-backup.tmp'))),
    profiles, orgs,
  };
  const mark = await markOf(layer, store, profiles, orgs);
  return { file: await layer.sealBackup(new TextEncoder().encode(JSON.stringify(payload))), madeAt, mark };
}

/** When the last backup was saved, and whether anything of the person's own has changed since. */
export async function backupStatus(input: Omit<BackupInput, 'home' | 'app'>): Promise<{ madeAt: number | null; changed: boolean; restoredAt: number | null }> {
  const [last, restored] = [await input.store.backupState(), await input.store.restoreState()];
  const mark = await markOf(input.layer, input.store, await readProfiles(input.profiles), savedOrgs(input.orgs));
  return { madeAt: last?.madeAt ?? null, changed: last?.mark !== mark, restoredAt: restored?.restoredAt ?? null };
}

// ── putting an identity back ────────────────────────────────────────────────

/** Fails when the words are not a valid phrase. */
export async function checkRestoreWords(mnemonic: string): Promise<void> {
  await seedFromMnemonic(mnemonic);
}

export interface RestoreProof { publicKey: string; signature: string }

/**
 * Show an organization that this phone holds the identity's keys, so it gives the identity
 * back. The text is client-core's `signedStatement('restore', …)`; it is put together here so
 * that these keys sign nothing else.
 */
export async function proveRestoreWords(input: { mnemonic: string; domain: string; nonce: string }, count = 4): Promise<{ proofs: RestoreProof[] }> {
  if (!/^[a-z0-9.:-]{1,255}$/i.test(input.domain) || !/^[\w-]{16,128}$/.test(input.nonce)) throw new Error('The organization sent something this app does not understand.');
  const seed = await seedFromMnemonic(input.mnemonic);
  return {
    proofs: Array.from({ length: count }, (_, i) => {
      const { publicKey, secretKey } = rotationKeyPair(seed, i);
      const text = `coactos-restore/v1\n${input.domain}\n${input.nonce}\n${b64(publicKey)}`;
      return { publicKey: b64(publicKey), signature: b64(signEd25519(new TextEncoder().encode(text), secretKey)) };
    }),
  };
}

export interface Restored { did: string; name: string; madeAt: number | null; orgs: SavedOrg[] }

/**
 * On a new phone, or on one where the phone's own backup put data back that is still locked: that
 * data is moved aside once the person's own file has opened, and put back if the restore fails.
 */
export async function restoreFromBackup(deps: RestoreDeps, input: { file: Uint8Array; mnemonic: string; passphrase: string }): Promise<Restored> {
  const locked = await (await deps.layer()).needsWords();
  if (!locked) await requireNewPhone(deps);
  checkBackupFile(input.file);
  const seed = await seedFromMnemonic(input.mnemonic);
  const p = readPayload(await openBackup(seed, input.file));
  requireSeedControls(seed, p.did, readLog(p.log));
  if (!input.passphrase) throw new Error('Choose a passphrase for this phone.');

  const aside = locked ? await setLockedDataAside(deps) : null;
  try { return await restoreFile(deps, p, input.passphrase, seed); } catch (e) {
    await deps.closeStores();
    if (aside && !await holdsIdentity(deps.home)) putBack(deps.home, aside);
    throw e;
  }
}

function restoreFile(deps: RestoreDeps, p: Payload, passphrase: string, seed: Uint8Array): Promise<Restored> {
  return restore(deps, p.name, passphrase, seed, async (staging, profiles, fresh) => {
    write(join(staging, TRUST_DB), unb64(p.trustDb));
    write(join(staging, APP_DB), unb64(p.appDb));
    const { layer, store, close } = await openStaged(staging, seed);
    try {
      const vta = await layer.getVta();
      if (vta?.did !== p.did) throw new BackupFileError('damaged');
      const ids = await makeProfiles(profiles, p.profiles, fresh);
      deps.step?.('profiles');
      await store.markRestored({ source: 'backup', backupAt: p.madeAt, orgs: p.orgs, profiles: ids });
      await store.recordBackup(p.madeAt, await markOf(layer, store, await readProfiles(profiles), p.orgs));
    } finally { await close(); }
    return { did: p.did, name: p.name, madeAt: p.madeAt, orgs: p.orgs };
  });
}

export async function restoreFromWords(deps: RestoreDeps, input: { mnemonic: string; did: string; log: string[]; name: string; passphrase: string }): Promise<Restored> {
  await requireNewPhone(deps);
  const name = input.name.trim();
  if (!name) throw new Error('Enter your name.');
  const seed = await seedFromMnemonic(input.mnemonic);
  let log: RotationLogEntry[];
  try { log = readLog(input.log); requireSeedControls(seed, input.did, log); } catch {
    throw new Error('What this organization has for you does not match your words, so nothing was restored.');
  }
  return restore(deps, name, input.passphrase, seed, async (staging) => {
    const { layer, store, close } = await openStaged(staging, seed);
    try {
      await layer.restoreFromSeedPhrase(input.mnemonic, input.did, log, name);
      await store.markRestored({ source: 'words' });
    } finally { await close(); }
    return { did: input.did, name, madeAt: null, orgs: [] };
  });
}

/**
 * The phone's own backup brought the data back without the key. Check that the words are
 * this identity's and put the key in place; everything else stays as it is.
 */
export async function unlockWithWords(deps: RestoreDeps, input: { mnemonic: string; passphrase: string }): Promise<Restored> {
  const { home, stack } = deps;
  const layer = await deps.layer();
  const vta = await layer.getVta();
  if (!vta || !await layer.needsWords()) throw new Error('This phone does not need your words. Nothing was changed.');
  if (!input.passphrase) throw new Error('Choose a passphrase for this phone.');
  const seed = await seedFromMnemonic(input.mnemonic);
  const log = await layer.rotationLog();
  try { requireSeedControls(seed, vta.did, log); } catch {
    throw new Error('These are not the words of the identity on this phone. Nothing was changed.');
  }
  const fresh = !await stack.exists(vta.name);
  try {
    await stack.open(vta.name, input.passphrase);
    const store = await deps.store();
    // The app asks each organization for its name again; until then its address will do.
    const orgs = (await store.sentTo()).map((url): SavedOrg => ({ url, orgName: new URL(url).host, role: 'member', vtnDid: null, addedAt: Date.now() }));
    await store.markRestored({ source: 'phone', orgs });
    deps.step?.('marked');
    await deps.closeStores();
    // The key last: until it is there, the phone keeps asking for the words.
    const tmp = join(home, STAGING, SECRETS);
    write(tmp, await deps.sealSecrets(input.passphrase, { [ROOT_SEED_KEY]: b64(seed) }));
    move(tmp, join(home, SECRETS));
    rmSync(join(home, STAGING), { recursive: true, force: true });
    return { did: vta.did, name: vta.name, madeAt: null, orgs };
  } catch (e) {
    await stack.close().catch(() => { /* it is about to be removed, or was never open */ });
    if (fresh) await stack.remove(vta.name).catch(() => { /* never made */ });
    throw e;
  }
}

/** Move the data that is still locked out of the way, so that the phone counts as new. Returns where it went. */
export async function setLockedDataAside(deps: RestoreDeps): Promise<string> {
  if (!await (await deps.layer()).needsWords()) throw new Error('This phone can be unlocked. Nothing was changed.');
  await deps.closeStores();
  const to = join(deps.home, BEFORE, String(Date.now()));
  for (const f of FILES) if (existsSync(join(deps.home, f))) move(join(deps.home, f), join(to, f));
  return to;
}

function putBack(home: string, from: string): void {
  for (const f of FILES) {
    rmSync(join(home, f), { force: true });
    if (existsSync(join(from, f))) move(join(from, f), join(home, f));
  }
  rmSync(from, { recursive: true, force: true });
}

async function requireNewPhone(deps: RestoreDeps): Promise<void> {
  if (await (await deps.layer()).getVta()) throw new Error('This phone already has an identity. Nothing was changed.');
}

const readLog = (log: string[]) => log.map((e) => decodeRotationLogEntry(unb64(e)));

function readPayload(content: Uint8Array): Payload {
  let p: Payload;
  try { p = JSON.parse(new TextDecoder().decode(content)) as Payload; } catch { throw new BackupFileError('damaged'); }
  if ((p?.schema?.trust ?? 0) > TRUST_SCHEMA_VERSION || (p?.schema?.app ?? 0) > APP_SCHEMA_VERSION) throw new BackupFileError('newer');
  const ok = p && Number.isSafeInteger(p.madeAt) && [p.did, p.name, p.trustDb, p.appDb].every((s) => typeof s === 'string' && s)
    && [p.log, p.profiles, p.orgs].every(Array.isArray) && p.log.length > 0
    && p.profiles.every((x) => typeof x?.id === 'string' && typeof x.label === 'string' && Array.isArray(x.claims));
  if (!ok) throw new BackupFileError('damaged');
  return p;
}

/** Open the staged databases as the app will: this also brings an older backup up to this version. */
async function openStaged(staging: string, seed: Uint8Array): Promise<{ layer: EmbeddedVtaLayer; store: AppStore; close(): Promise<void> }> {
  mkdirSync(dirname(join(staging, APP_DB)), { recursive: true });
  const secrets = new Map([[ROOT_SEED_KEY, b64(seed)]]);
  const secretStore: SecretStore = { get: async (k) => secrets.get(k) ?? null, set: async (k, v) => void secrets.set(k, v), delete: async (k) => void secrets.delete(k) };
  const opened: SqliteDataSource[] = [];
  const close = async () => { for (const db of opened) await db.close(); };
  try {
    for (const file of [TRUST_DB, APP_DB]) {
      const db = new SqliteDataSource(join(staging, file));
      opened.push(db);
      const check = await db.get<{ integrity_check: string }>('PRAGMA integrity_check');
      if (check?.integrity_check !== 'ok' || await db.get('PRAGMA foreign_key_check')) throw new BackupFileError('damaged');
    }
    return { layer: await EmbeddedVtaLayer.open(opened[0], secretStore), store: await AppStore.open(opened[1]), close };
  } catch (e) { await close(); throw e; }
}

/** Make the profiles again; the stack gives each a new id. Returns old id → new id. */
async function makeProfiles(port: ProfilesPort, from: BackupProfile[], fresh: boolean): Promise<Record<string, string>> {
  const already = await port.list();
  const ids: Record<string, string> = {};
  for (const p of from) {
    const made = await port.create({ label: p.label, ...(p.purpose ? { purpose: p.purpose } : {}), visibility: p.visibility });
    ids[p.id] = made.uuid;
    for (const c of p.claims) await port.addClaim({ profileUuid: made.uuid, claimKey: c.claimKey, claimValue: c.claimValue, disclosure: c.disclosure });
  }
  const main = from.find((p) => p.isDefault);
  if (main) await port.update(ids[main.id], { setDefault: true });
  // Whatever a brand-new agent started with is not the person's.
  if (fresh && from.length) for (const p of already) await port.remove(p.uuid);
  return ids;
}

interface Marker { agent: string | null; had: string[] | null }

async function restore(deps: RestoreDeps, name: string, passphrase: string, seed: Uint8Array,
  build: (staging: string, profiles: ProfilesPort, freshAgent: boolean) => Promise<Restored>): Promise<Restored> {
  const { home, stack } = deps;
  if (!passphrase) throw new Error('Choose a passphrase for this phone.');
  const staging = join(home, STAGING);
  await deps.closeStores();
  await recoverInterruptedRestore(home, (n) => stack.remove(n));
  const keep = await hasContent(deps);
  const fresh = !await stack.exists(name);
  const marker: Marker = { agent: fresh ? name : null, had: null };
  const mark = () => write(join(staging, 'marker.json'), new TextEncoder().encode(JSON.stringify(marker)));
  try {
    mark();
    const profiles = await stack.open(name, passphrase);
    deps.step?.('agent');
    const out = await build(staging, profiles, fresh);
    write(join(staging, SECRETS), await deps.sealSecrets(passphrase, { [ROOT_SEED_KEY]: b64(seed) }));
    deps.step?.('built');

    await deps.closeStores();
    marker.had = FILES.filter((f) => existsSync(join(home, f)));
    mark();
    for (const f of marker.had) { move(join(home, f), join(staging, 'previous', f)); deps.step?.(`aside ${f}`); }
    // The trust database last: with it, this phone has its identity.
    for (const f of [APP_DB, SECRETS, TRUST_DB]) { move(join(staging, f), join(home, f)); deps.step?.(`placed ${f}`); }
    finish(home, keep);
    return out;
  } catch (e) {
    await deps.closeStores();
    if (await holdsIdentity(home)) { finish(home, keep); throw e; }
    await stack.close().catch(() => { /* it is about to be removed, or was never open */ });
    await recoverInterruptedRestore(home, (n) => stack.remove(n));
    throw e;
  }
}

/** Undo a restore that was cut short, or tidy up after one that made it. Call before the stores are opened. */
export async function recoverInterruptedRestore(home: string, removeAgent: (name: string) => Promise<void>): Promise<void> {
  const staging = join(home, STAGING);
  if (!existsSync(staging)) return;
  // `true`: what was there before is worth keeping whenever this cannot tell.
  if (await holdsIdentity(home)) { finish(home, existsSync(join(staging, 'previous'))); return; }
  let marker: Marker = { agent: null, had: null };
  try { marker = JSON.parse(readFileSync(join(staging, 'marker.json'), 'utf8')) as Marker; } catch { /* stopped before anything was done */ }
  if (marker.had) {
    for (const f of FILES) {
      const before = join(staging, 'previous', f);
      if (existsSync(before)) move(before, join(home, f));
      else if (!marker.had.includes(f)) rmSync(join(home, f), { force: true });
    }
  }
  if (marker.agent) await removeAgent(marker.agent);
  rmSync(staging, { recursive: true, force: true });
}

async function holdsIdentity(home: string): Promise<boolean> {
  if (!existsSync(join(home, TRUST_DB))) return false;
  const db = new SqliteDataSource(join(home, TRUST_DB));
  try {
    if (!await db.get("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'identities'")) return false;
    return Boolean(await db.get("SELECT 1 FROM identities WHERE role = 'vta' AND custody = 'local'"));
  } finally { await db.close(); }
}

/** Whether a phone without an identity still has something of someone's on it. It is moved aside, never deleted. */
async function hasContent(deps: RestoreDeps): Promise<boolean> {
  const [documents, skills, , assets, , , agents] = await (await deps.store()).contentMark() as unknown[][];
  return Boolean(documents.length || skills.length || assets.length || agents?.length || holdsKey(join(deps.home, SECRETS)));
}

function finish(home: string, keepPrevious: boolean): void {
  const staging = join(home, STAGING);
  if (keepPrevious && existsSync(join(staging, 'previous'))) move(join(staging, 'previous'), join(home, BEFORE, String(Date.now())));
  rmSync(staging, { recursive: true, force: true });
}

function write(path: string, bytes: Uint8Array): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, bytes, { mode: 0o600 });
  const fd = openSync(path, 'r+');
  try { fsyncSync(fd); } finally { closeSync(fd); }
}

function move(from: string, to: string): void {
  mkdirSync(dirname(to), { recursive: true });
  renameSync(from, to);
}
