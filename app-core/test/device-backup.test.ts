/** Backup and restore of a whole phone: real databases and files, with a stand-in for the stack's agent. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomUUID, scryptSync } from 'node:crypto';
import { SqliteDataSource } from '@p2p-trust-stack/core/db/sqlite-data-source.js';
import { artifactDigest, EmbeddedVtaLayer, encodeRotationLogEntry, openBackup, sealBackup, seedFromMnemonic, type HandshakeMessage } from '@coactos/vta-core';
import {
  APP_SCHEMA_VERSION, AppStore, KeyVault, backupStatus, checkRestoreWords, proveRestoreWords, createBackup, recoverInterruptedRestore, restoreFromBackup, restoreFromWords,
  setLockedDataAside, unlockWithWords,
  type RestoreDeps, type SavedOrg,
} from '../src/index.ts';

const ACME = 'https://acme.example.com';
const BETA = 'https://beta.example.com';
const ORGS: SavedOrg[] = [
  { url: ACME, orgName: 'Acme Co-op', role: 'founding_admin', vtnDid: 'did:peer:4acme', addedAt: 5 },
  { url: BETA, orgName: 'Beta Garden', role: 'member', vtnDid: null, addedAt: 6 },
];
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'coactos-backup-test-'));
process.on('exit', () => fs.rmSync(root, { recursive: true, force: true }));

interface Profile { uuid: string; label: string; purpose: string | null; visibility: string; isDefault: boolean; claims: Array<{ claimKey: string; claimValue: string | null; disclosure: string }> }

/** One phone. Its agents outlive a "crash", as its files do. */
function phone(home = fs.mkdtempSync(path.join(root, 'phone-'))) {
  const agents = new Map<string, Profile[]>();
  let open: Profile[] | null = null;
  let vta: Promise<EmbeddedVtaLayer> | null = null;
  let app: Promise<AppStore> | null = null;
  let files: SqliteDataSource[] = [];
  const need = (id: string) => { const p = open?.find((x) => x.uuid === id); if (!p) throw new Error('no such profile'); return p; };
  const profiles = {
    list: async () => open!.map(({ claims: _c, ...p }) => p),
    claims: async (id: string) => need(id).claims,
    create: async (i: { label: string; purpose?: string; visibility?: string }) => {
      const p = { uuid: randomUUID(), label: i.label, purpose: i.purpose ?? null, visibility: i.visibility ?? 'private', isDefault: !open!.length, claims: [] };
      open!.push(p);
      return p;
    },
    update: async (id: string, i: { setDefault?: boolean }) => { need(id); if (i.setDefault) open!.forEach((p) => { p.isDefault = p.uuid === id; }); },
    remove: async (id: string) => { open!.splice(open!.indexOf(need(id)), 1); },
    addClaim: async (i: { profileUuid: string; claimKey: string; claimValue?: string | null; disclosure?: string }) => {
      need(i.profileUuid).claims.push({ claimKey: i.claimKey, claimValue: i.claimValue ?? null, disclosure: i.disclosure ?? 'discretionary' });
    },
  };
  const db = (f: string) => { fs.mkdirSync(path.dirname(path.join(home, f)), { recursive: true }); const d = new SqliteDataSource(path.join(home, f)); files.push(d); return d; };
  const secrets = path.join(home, 'coactos-secrets.json');
  const vault = new KeyVault(secrets, async (p, salt) => scryptSync(p, salt, 32, { N: 2 }));
  const deps: RestoreDeps = {
    home,
    stack: {
      exists: async (n) => agents.has(n),
      open: async (n) => { if (!agents.has(n)) agents.set(n, []); open = agents.get(n)!; return profiles; },
      close: async () => { open = null; vault.close(); },
      remove: async (n) => { agents.delete(n); },
    },
    layer: () => (vta ??= (async () => {
      if (!vault.isOpen && !fs.existsSync(secrets)) await vault.open('pass-1');
      return EmbeddedVtaLayer.open(db('coactos-vta.db'), vault.store());
    })()),
    sealSecrets: (p, s) => vault.seal(p, s),
    store: () => (app ??= AppStore.open(db('trust-apps/coactos/coactos.db'))),
    closeStores: async () => { vta = null; app = null; for (const f of files) await f.close(); files = []; },
  };
  const backup = async (orgs = ORGS) => createBackup({ home, layer: await deps.layer(), store: await deps.store(), profiles, orgs, app: '9.9.9' });
  const status = async (orgs = ORGS) => backupStatus({ layer: await deps.layer(), store: await deps.store(), profiles, orgs });
  return { home, deps, agents, profiles, backup, status };
}
type Phone = ReturnType<typeof phone>;

const wireLog = async (l: EmbeddedVtaLayer) => (await l.rotationLog()).map((e) => Buffer.from(encodeRotationLogEntry(e)).toString('base64'));

/** Pat's phone, with one of everything. */
async function pat() {
  const p = phone();
  await p.deps.stack.open('Pat', 'pass-1');
  const layer = await p.deps.layer();
  const { mnemonic, did } = await layer.createVta('Pat');
  const s = await p.deps.store();
  const doc = await s.createDocument({ title: 'Garden notes', content: 'Beans and peas', tags: ['home'] });
  await s.updateDocument(doc.uuid, { content: 'Beans, peas and leeks' });
  const gone = await s.createDocument({ title: 'Deleted', content: 'WAS-DELETED-TEXT' });
  await s.removeDocument(gone.uuid);
  const asset = await s.createAsset({ kind: 'external', name: 'Poster', contentRef: 'https://example.com/p' });
  await s.addAssetVersion(asset.uuid, { contentRef: 'https://example.com/p2' });
  await s.grant(asset.uuid, 'connection', 'did:x:kay');
  const baking = await s.createSkill({ name: 'Baking', mastery: 'expert' });
  await s.createSkill({ name: 'Chess', mastery: 'mid' });
  await s.setSkillHidden(baking.uuid, BETA, true);
  const work = await p.profiles.create({ label: 'Work', purpose: 'Facilitator' });
  await p.profiles.addClaim({ profileUuid: work.uuid, claimKey: 'role', claimValue: 'Baker', disclosure: 'always' });
  const home = await p.profiles.create({ label: 'Home' });
  await p.profiles.addClaim({ profileUuid: home.uuid, claimKey: 'address', claimValue: '12 Elm St' });
  await p.profiles.update(home.uuid, { setDefault: true });
  await s.chooseProfile(ACME, work.uuid);
  await connect(layer);
  return { ...p, mnemonic, did, doc, asset };
}

/** A connection made in person with Kay. */
async function connect(mine: EmbeddedVtaLayer) {
  const kay = await phone().deps.layer();
  await kay.createVta('Kay');
  const [me, them] = [(await mine.getVta())!, (await kay.getVta())!];
  const base = { v: 1, instance: ACME, session: 's1', nonce: 'n1', method: 'in_person' };
  const ask = await mine.signRelationshipMessage({ ...base, type: 'coactos-relationship-request', to: them.did } as unknown as HandshakeMessage);
  const kayLog = await wireLog(kay);
  const accept = await kay.signRelationshipMessage({ ...base, type: 'coactos-relationship-accept', to: me.did, requestDigest: artifactDigest(ask.message) } as unknown as HandshakeMessage);
  await mine.completeRelationship({ instance: ACME, session: 's1', nonce: 'n1', method: 'in_person', peer: { did: them.did, name: 'Kay', rotationLog: kayLog }, request: ask, accept } as never);
}

/** Everything a person would notice, without the ids a restore gives anew. */
async function seen(p: Phone) {
  const [l, s] = [await p.deps.layer(), await p.deps.store()];
  const profiles = await Promise.all((await p.profiles.list()).map(async ({ uuid, ...x }) => ({ ...x, claims: await p.profiles.claims(uuid) })));
  const label = async (id: string) => (await p.profiles.list()).find((x) => x.uuid === id)?.label;
  const docs = await s.listDocuments();
  const assets = await s.listAssets();
  return {
    did: (await l.getVta())!.did, name: (await l.getVta())!.name, words: await l.exportSeedPhrase(), people: await l.listRelationships(),
    documents: await Promise.all(docs.map((d) => s.getDocument(d.uuid))), assets,
    versions: await Promise.all(assets.map((a) => s.listAssetVersions(a.uuid))), shared: await Promise.all(assets.map((a) => s.listPermissions(a.uuid))),
    skills: await s.listSkills(), profiles, choices: await Promise.all((await s.profileChoices()).map(async (c) => [c.org, await label(c.profileUuid)])),
  };
}
const files = (home: string) => (fs.readdirSync(home, { recursive: true }) as string[]).filter((f) => fs.statSync(path.join(home, f)).isFile() && !/-(wal|shm)$/.test(f)).sort();
const has = async (p: Phone) => (await (await p.deps.layer()).getVta())?.did ?? null;
const says = (re: RegExp) => (e: Error) => { assert.match(e.message, re); return true; };

test('a backup brings everything of the person’s back to a new phone, and the file says nothing about them', async () => {
  const old = await pat();
  const before = await seen(old);
  assert.deepEqual([before.people.length, before.documents[0].events.length, before.versions[0].length], [1, 2, 2]);
  const { file, madeAt, mark } = await old.backup();
  const raw = Buffer.from(file).toString('latin1');
  // The name in quotes: three letters alone turn up by chance in a locked file of this size.
  for (const secret of ['"Pat"', 'Garden', 'acme', old.did, 'did:', ...old.mnemonic.split(' ').filter((w) => w.length > 5)]) assert.ok(!raw.includes(secret), secret);
  assert.equal(raw.slice(0, 15), 'CoActOS backup\n');
  assert.notDeepEqual((await old.backup()).file.slice(16, 80), file.slice(16, 80), 'salt, check and nonce are new every time');

  const inside = JSON.parse(Buffer.from(await openBackup(await seedFromMnemonic(old.mnemonic), file)).toString()) as { trustDb: string; appDb: string };
  const seed = Buffer.from(await seedFromMnemonic(old.mnemonic));
  for (const d of [inside.trustDb, inside.appDb].map((x) => Buffer.from(x, 'base64'))) {
    assert.ok(!d.includes(seed) && !d.includes(seed.toString('base64')) && !d.includes(old.mnemonic), 'no seed or words, even inside');
    assert.ok(!d.includes('WAS-DELETED-TEXT'), 'nothing deleted is carried along');
  }

  const next = phone();
  assert.equal(await has(next), null); // the app looks before anything is restored
  const out = await restoreFromBackup(next.deps, { file, mnemonic: `  ${old.mnemonic.toUpperCase().replaceAll(' ', '\n')} `, passphrase: 'pass-2' });
  assert.deepEqual([out.did, out.name, out.madeAt, out.orgs], [old.did, 'Pat', madeAt, ORGS]);
  assert.deepEqual(await seen(next), before);
  const kept = fs.readFileSync(path.join(next.home, 'coactos-secrets.json'), 'utf8');
  assert.ok(kept.includes('"locked":1') && !kept.includes(seed.toString('base64')), 'the key is locked with the new passphrase from the start');
  const state = (await (await next.deps.store()).restoreState())!;
  assert.deepEqual([state.source, state.backupAt, state.orgs, state.settled], ['backup', madeAt, ORGS, []]);
  assert.deepEqual(files(next.home), ['coactos-secrets.json', 'coactos-vta.db', 'trust-apps/coactos/coactos.db'], 'nothing is left lying around');
  assert.deepEqual([(await next.status()).madeAt, (await next.status()).changed], [madeAt, false]);

  await (await old.deps.store()).recordBackup(madeAt, mark);
  assert.equal((await old.status()).changed, false);
  await (await old.deps.store()).updateDocument(old.doc.uuid, { title: 'Garden' });
  assert.equal((await old.status()).changed, true);
});

test('wrong words, other words, a damaged file, a changed one, a newer one and some other file are told apart, and leave the phone new', async () => {
  const old = await pat();
  const other = await (await phone().deps.layer()).createVta('Other');
  const { file } = await old.backup();
  const next = phone();
  const attempt = (f: Uint8Array, mnemonic = old.mnemonic) => restoreFromBackup(next.deps, { file: f, mnemonic, passphrase: 'x' });
  const redo = (f: Uint8Array) => { const body = f.slice(0, -32); return new Uint8Array(Buffer.concat([body, createHash('sha256').update(body).digest()])); };
  const flip = (at: number) => { const f = file.slice(); f[at] ^= 1; return f; };

  await assert.rejects(attempt(file, old.mnemonic.replace(/^\w+/, 'coactos')), says(/phrase is not valid/));
  await assert.rejects(attempt(file, other.mnemonic), says(/belongs to a different identity/));
  await assert.rejects(attempt(file.slice(0, -100)), says(/damaged or incomplete/));
  await assert.rejects(attempt(flip(500)), says(/damaged/));
  await assert.rejects(attempt(redo(flip(500))), says(/damaged/), 'a changed file with a matching checksum');
  await assert.rejects(attempt(redo(flip(70))), says(/damaged/), 'the header is protected too');
  const v2 = file.slice(); v2[15] = 2;
  await assert.rejects(attempt(redo(v2)), says(/newer version/));
  await assert.rejects(attempt(new TextEncoder().encode('%PDF-1.7 something else entirely')), says(/not a CoActOS backup/));
  await assert.rejects(attempt(new Uint8Array()), says(/not a CoActOS backup/));

  const seed = await seedFromMnemonic(old.mnemonic);
  const inside = JSON.parse(Buffer.from(await openBackup(seed, file)).toString());
  const seal = (p: unknown) => sealBackup(seed, new TextEncoder().encode(JSON.stringify(p)));
  await assert.rejects(attempt(await seal({ ...inside, schema: { ...inside.schema, app: APP_SCHEMA_VERSION + 1 } })), says(/newer version/));
  await assert.rejects(attempt(await seal({ ...inside, did: other.did })), Error);
  await assert.rejects(attempt(await seal({ ...inside, appDb: Buffer.from('not a database').toString('base64') })), Error);
  await assert.rejects(attempt(await seal({ hello: 1 })), says(/damaged/));

  assert.equal(await has(next), null);
  assert.equal(next.agents.size, 0);
  assert.ok(!files(next.home).some((f) => /restore|secrets/.test(f)));
  await attempt(file);
  assert.equal(await has(next), old.did, 'and it still works afterwards');
});

test('a phone that has an identity is never written to', async () => {
  const old = await pat();
  const { file } = await old.backup();
  const mine = phone();
  await mine.deps.stack.open('Kim', 'x');
  const kim = await (await mine.deps.layer()).createVta('Kim');
  await (await mine.deps.store()).createDocument({ title: 'Kim’s own' });
  const before = await seen(mine);
  await assert.rejects(restoreFromBackup(mine.deps, { file, mnemonic: old.mnemonic, passphrase: 'x' }), says(/already has an identity/));
  await assert.rejects(restoreFromWords(mine.deps, { mnemonic: old.mnemonic, did: old.did, log: await wireLog(await old.deps.layer()), name: 'Pat', passphrase: 'x' }), says(/already has an identity/));
  assert.deepEqual(await seen(mine), before);
  assert.equal(before.did, kim.did);
  assert.deepEqual([...mine.agents.keys()], ['Kim']);
});

const STEPS = ['agent', 'profiles', 'built', 'aside trust-apps/coactos/coactos.db', 'aside coactos-vta.db', 'placed trust-apps/coactos/coactos.db', 'placed coactos-secrets.json'];

test('a restore that fails or is cut short at any step leaves the phone new, and can be done again', async () => {
  const old = await pat();
  const { file } = await old.backup();
  const run = (p: Phone) => restoreFromBackup(p.deps, { file, mnemonic: old.mnemonic, passphrase: 'x' });
  for (const at of STEPS) {
    for (const crash of [false, true]) {
      const p = phone();
      await p.deps.store(); // the app has made its empty database already
      let died = false;
      p.deps.step = (s) => { if (s === at) { died = true; throw new Error('stop here'); } };
      if (crash) {
        // The app is killed: nothing gets to tidy up. Freeze the files as they are at that moment.
        const frozen = path.join(root, randomUUID());
        p.deps.step = (s) => { if (s === at) { died = true; fs.cpSync(p.home, frozen, { recursive: true }); throw new Error('stop here'); } };
        await assert.rejects(run(p), says(/stop here/));
        const again = phone(frozen);
        again.agents.set('Pat', []);
        await recoverInterruptedRestore(frozen, async (n) => { again.agents.delete(n); });
        assert.equal(again.agents.size, 0, at);
        assert.equal(await has(again), null, at);
        assert.deepEqual(await (await again.deps.store()).listDocuments(), [], at);
        assert.ok(!files(frozen).some((f) => /coactos-restore|secrets/.test(f)), at);
        await run(again);
        assert.equal(await has(again), old.did, at);
      } else {
        await assert.rejects(run(p), says(/stop here/));
        assert.equal(await has(p), null, at);
        assert.equal(p.agents.size, 0, at);
        assert.ok(!files(p.home).some((f) => /coactos-restore|secrets/.test(f)), at);
        p.deps.step = undefined;
        await run(p);
        assert.equal((await seen(p)).documents.length, 1, at);
      }
      assert.ok(died, `${at} was reached`);
    }
  }
});

test('cut short after the identity is in place, the restore counts as done', async () => {
  const old = await pat();
  const { file } = await old.backup();
  const p = phone();
  const frozen = path.join(root, randomUUID());
  p.deps.step = (s) => { if (s === 'placed coactos-vta.db') fs.cpSync(p.home, frozen, { recursive: true }); };
  await restoreFromBackup(p.deps, { file, mnemonic: old.mnemonic, passphrase: 'x' });
  const again = phone(frozen);
  await recoverInterruptedRestore(frozen, async () => assert.fail('the agent belongs to the restored identity now'));
  assert.equal(await has(again), old.did);
  assert.ok((await (await again.deps.store()).restoreState())!.orgs, 'the organization list is still waiting to be taken over');
  assert.ok(!fs.existsSync(path.join(frozen, 'coactos-restore')));
});

test('something left on a phone without an identity is moved aside, not deleted', async () => {
  const old = await pat();
  const { file } = await old.backup();
  const p = phone();
  await (await p.deps.store()).createDocument({ title: 'Left behind' });
  await restoreFromBackup(p.deps, { file, mnemonic: old.mnemonic, passphrase: 'x' });
  const [aside] = fs.readdirSync(path.join(p.home, 'coactos-before-restore'));
  const s = await AppStore.open(new SqliteDataSource(path.join(p.home, 'coactos-before-restore', aside, 'trust-apps/coactos/coactos.db')));
  assert.deepEqual((await s.listDocuments()).map((d) => d.title), ['Left behind']);
});

test('the words and the public log bring the identity back; a log that does not match them does not', async () => {
  const old = await pat();
  const log = await wireLog(await old.deps.layer());
  await checkRestoreWords(old.mnemonic);
  const ask = { mnemonic: old.mnemonic, domain: 'acme.example.com', nonce: 'n'.repeat(43) };
  const { proofs } = await proveRestoreWords(ask);
  assert.equal(new Set(proofs.map((p) => p.publicKey)).size, 4);
  assert.ok(!JSON.stringify(proofs).includes(old.mnemonic.split(' ')[0] + ' '));
  for (const bad of [{ domain: 'a\nb' }, { nonce: 'short' }, { nonce: `${ask.nonce}\nx` }]) await assert.rejects(proveRestoreWords({ ...ask, ...bad }), says(/does not understand/));
  await assert.rejects(checkRestoreWords('one two three'), says(/not valid/));

  const p = phone();
  const stranger = await (await phone().deps.layer()).createVta('Other');
  await assert.rejects(restoreFromWords(p.deps, { mnemonic: stranger.mnemonic, did: old.did, log, name: 'Pat', passphrase: 'x' }), says(/does not match your words/));
  await assert.rejects(restoreFromWords(p.deps, { mnemonic: old.mnemonic, did: old.did, log: ['AAAA'], name: 'Pat', passphrase: 'x' }), says(/does not match your words/));
  assert.equal(await has(p), null);

  await restoreFromWords(p.deps, { mnemonic: old.mnemonic, did: old.did, log, name: ' Pat ', passphrase: 'x' });
  const l = await p.deps.layer();
  assert.equal(await l.exportSeedPhrase(), old.mnemonic);
  assert.deepEqual(await l.provisionContext('coactos').then((c) => c.signingKeyPair), await (await old.deps.layer()).provisionContext('coactos').then((c) => c.signingKeyPair));
  const state = (await (await p.deps.store()).restoreState())!;
  assert.deepEqual([state.source, state.skillRevision, state.settled], ['words', 0, []]);
});

test('a backup from an earlier version of the app data is brought up to date', async () => {
  const old = await pat();
  const seed = await seedFromMnemonic(old.mnemonic);
  const inside = JSON.parse(Buffer.from(await openBackup(seed, (await old.backup()).file)).toString());
  const tmp = path.join(root, 'old.db');
  fs.writeFileSync(tmp, Buffer.from(inside.appDb, 'base64'));
  const db = new SqliteDataSource(tmp);
  await db.exec("DROP TABLE backup_state; DROP TABLE restore_state; DROP TABLE restore_org; DELETE FROM app_schema_migrations WHERE filename LIKE '0009%'");
  await db.close();
  const file = await sealBackup(seed, new TextEncoder().encode(JSON.stringify({ ...inside, schema: { ...inside.schema, app: 8 }, appDb: fs.readFileSync(tmp).toString('base64') })));
  const p = phone();
  await restoreFromBackup(p.deps, { file, mnemonic: old.mnemonic, passphrase: 'x' });
  assert.equal((await seen(p)).documents.length, 1);
});

test('taking over what organizations hold shows none of them more than before', async () => {
  const p = phone();
  const s = await p.deps.store();
  await assert.rejects(s.settleRestoredOrg(ACME, { skillRevision: 0, skills: [], profileRevision: 0 }, 'same'), says(/not restored/));
  await s.markRestored({ source: 'words' });
  const visible = async (o: string) => (await s.skillSnapshot(o)).skills.map((k) => `${k.name} ${k.mastery}`);
  await s.settleRestoredOrg(ACME, { skillRevision: 1000, skills: [{ name: 'Baking', mastery: 'mid' }, { name: 'Chess', mastery: 'mid' }], profileRevision: 77 }, 'theirs');
  await s.settleRestoredOrg(`${BETA}/`, { skillRevision: 9e12, skills: [{ name: 'baking', mastery: 'expert', category: 'Kitchen' }, { name: 'Welding', mastery: 'learning' }], profileRevision: 0 }, 'theirs');
  assert.deepEqual(await visible(ACME), ['Baking expert', 'Chess mid']);
  assert.deepEqual(await visible(BETA), ['Baking expert', 'Welding learning']);
  assert.deepEqual(await visible('https://new.example.com'), ['Baking expert', 'Chess mid', 'Welding learning'], 'one that never had any starts as every new one does');
  assert.ok((await s.skillSnapshot(BETA)).revision > 9e12, 'the next send counts as newer');
  assert.ok((await s.prepareProfile(ACME, 'x')).revision > 77);
  assert.deepEqual((await s.restoreState())!.settled, [ACME, BETA]);

  const kept = (await s.skillSnapshot(ACME)).skills.length;
  await s.settleRestoredOrg('https://c.example.com', { skillRevision: 5, skills: [], profileRevision: 0 }, 'mine');
  assert.equal((await visible('https://c.example.com')).length, 3);
  assert.equal((await s.skillSnapshot(ACME)).skills.length, kept);
});

/** What a phone gets from its own automatic backup: everything but what the rules leave out. */
async function fromPhoneBackup(old: Phone) {
  const p = phone();
  await old.deps.closeStores();
  fs.cpSync(old.home, p.home, { recursive: true, filter: (f) => !f.endsWith('coactos-secrets.json') });
  return p;
}

test('data that came back without its key opens with the right words only, and stays as it was', async () => {
  const old = await pat();
  await (await old.deps.store()).skillSnapshot(ACME);
  await (await old.deps.store()).recordSkillSync(ACME, { revision: 1 });
  const before = await seen(old);
  const p = await fromPhoneBackup(old);
  const l = await p.deps.layer();
  assert.deepEqual([await l.needsWords(), await has(p)], [true, old.did]);
  await assert.rejects(restoreFromWords(p.deps, { mnemonic: old.mnemonic, did: old.did, log: await wireLog(l), name: 'Pat', passphrase: 'x' }), says(/already has an identity/));
  await assert.rejects(l.createVta('Someone new'));
  const other = await (await phone().deps.layer()).createVta('Other');
  await assert.rejects(unlockWithWords(p.deps, { mnemonic: other.mnemonic, passphrase: 'x' }), says(/not the words of the identity/));
  assert.deepEqual([await (await p.deps.layer()).needsWords(), p.agents.size], [true, 0]);

  p.deps.step = () => { throw new Error('stopped'); };
  await assert.rejects(unlockWithWords(p.deps, { mnemonic: old.mnemonic, passphrase: 'x' }), says(/stopped/));
  assert.deepEqual([await (await p.deps.layer()).needsWords(), p.agents.size], [true, 0]);
  p.deps.step = undefined;

  await unlockWithWords(p.deps, { mnemonic: old.mnemonic, passphrase: 'x' });
  const after = await seen(p);
  assert.deepEqual({ ...after, profiles: 0, choices: 0 }, { ...before, profiles: 0, choices: 0 });
  assert.equal(await (await p.deps.layer()).needsWords(), false);
  const state = (await (await p.deps.store()).restoreState())!;
  assert.deepEqual([state.source, state.settled, (state.orgs as SavedOrg[]).map((o) => o.url)], ['phone', [], [ACME]]);
  await assert.rejects(unlockWithWords(p.deps, { mnemonic: old.mnemonic, passphrase: 'x' }), says(/does not need your words/));
  await assert.rejects(setLockedDataAside(p.deps), says(/can be unlocked/));
});

test('without the words, the locked data is set aside and the phone counts as new', async () => {
  const old = await pat();
  const p = await fromPhoneBackup(old);
  await setLockedDataAside(p.deps);
  assert.equal(await has(p), null);
  const [aside] = fs.readdirSync(path.join(p.home, 'coactos-before-restore'));
  assert.ok(fs.existsSync(path.join(p.home, 'coactos-before-restore', aside, 'coactos-vta.db')));
  assert.ok(fs.existsSync(path.join(p.home, 'coactos-before-restore', aside, 'trust-apps/coactos/coactos.db')));
});

test('a backup file can be chosen over what the phone’s own backup brought back, which stays if that fails', async () => {
  const old = await pat();
  const earlier = await fromPhoneBackup(old);
  await (await old.deps.store()).createDocument({ title: 'Written later', content: 'Leeks' });
  const [{ file }, before] = [await old.backup(), await seen(old)];

  const still = async () => assert.deepEqual([await (await earlier.deps.layer()).needsWords(), await has(earlier), earlier.agents.size], [true, old.did, 0]);
  const other = await (await phone().deps.layer()).createVta('Other');
  await assert.rejects(restoreFromBackup(earlier.deps, { file, mnemonic: other.mnemonic, passphrase: 'x' }));
  await assert.rejects(restoreFromBackup(earlier.deps, { file: file.slice(0, 200), mnemonic: old.mnemonic, passphrase: 'x' }));
  await assert.rejects(restoreFromBackup(earlier.deps, { file, mnemonic: old.mnemonic, passphrase: '' }), says(/passphrase/));
  await still();
  for (const at of ['agent', 'profiles', 'built', 'placed trust-apps/coactos/coactos.db']) {
    earlier.deps.step = (n) => { if (n === at) throw new Error('stopped'); };
    await assert.rejects(restoreFromBackup(earlier.deps, { file, mnemonic: old.mnemonic, passphrase: 'x' }), says(/stopped/), at);
    await still();
  }
  earlier.deps.step = undefined;

  const out = await restoreFromBackup(earlier.deps, { file, mnemonic: old.mnemonic, passphrase: 'pass-2' });
  assert.deepEqual(out.orgs, ORGS, 'the organizations too');
  assert.deepEqual(await seen(earlier), before);
  assert.equal(await (await earlier.deps.layer()).needsWords(), false);
  assert.equal(fs.readdirSync(path.join(earlier.home, 'coactos-before-restore')).length, 1, 'what was there is kept aside');
});
