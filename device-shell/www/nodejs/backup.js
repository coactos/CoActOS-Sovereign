/**
 * Backing this phone up, and putting an identity back on a new one, as bridge ops.
 * `@coactos/app-core` does the work (device-backup.ts); this only connects it to the
 * phone's stores and the stack. The 24 words arrive here from the restore screen and go
 * nowhere else: they are not logged, stored or put in an error.
 */
import { Buffer } from 'node:buffer';
import { readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';

export function registerBackupOps(channel, run, send, deps) {
  const core = () => import('./vta.bundle.mjs');
  /** Undo a restore that was cut short, once, before the stores are first opened. */
  let recovered = null;
  const recover = () => (recovered ??= core().then((c) => c.recoverInterruptedRestore(deps.home, deps.stack.remove))
    .catch((e) => { recovered = null; throw e; }));
  /** While files are being swapped, everything else waits. */
  let swap = Promise.resolve();

  const bon = (op, fn) => channel.on(op, (...args) => {
    const { id, ...p } = args[0] ?? {};
    run(op, async () => {
      try { await recover(); send(op, { id, ok: true, result: await fn(await core(), p) }); }
      catch (e) { send(op, { id, ok: false, error: String((e && e.message) || e) }); }
    });
  });
  /** One restore at a time, with the other ops held back until it is over. */
  const alone = (fn) => {
    const mine = swap.then(fn);
    swap = mine.then(() => {}, () => {});
    return mine;
  };

  const state = async (p) => ({ layer: await deps.layer(), store: await deps.store(), profiles: deps.profiles(), orgs: p.orgs });
  bon('backup.create', async (c, p) => {
    const { file, madeAt, mark } = await c.createBackup({ home: deps.home, app: String(p.app ?? ''), ...await state(p) });
    return { file: Buffer.from(file).toString('base64'), madeAt, mark };
  });
  bon('backup.saved', async (_c, p) => (await deps.store()).recordBackup(p.madeAt, String(p.mark ?? '')));
  bon('backup.status', async (c, p) => c.backupStatus(await state(p)));

  bon('restore.checkWords', (c, p) => c.checkRestoreWords(String(p.mnemonic ?? '')));
  bon('restore.prove', (c, p) => c.proveRestoreWords({ mnemonic: String(p.mnemonic ?? ''), domain: String(p.domain ?? ''), nonce: String(p.nonce ?? '') }));
  bon('restore.fromBackup', (c, p) => alone(() => c.restoreFromBackup(deps, {
    file: new Uint8Array(Buffer.from(String(p.file ?? ''), 'base64')), mnemonic: String(p.mnemonic ?? ''), passphrase: String(p.passphrase ?? ''),
  })));
  bon('restore.fromWords', (c, p) => alone(() => c.restoreFromWords(deps, {
    mnemonic: String(p.mnemonic ?? ''), did: String(p.did ?? ''), log: Array.isArray(p.log) ? p.log.map(String) : [],
    name: String(p.name ?? ''), passphrase: String(p.passphrase ?? ''),
  })));
  bon('restore.needsWords', async () => (await deps.layer()).needsWords());
  bon('restore.unlock', (c, p) => alone(() => c.unlockWithWords(deps, { mnemonic: String(p.mnemonic ?? ''), passphrase: String(p.passphrase ?? '') })));
  bon('restore.setAside', (c) => alone(async () => { await c.setLockedDataAside(deps); }));

  bon('identity.check', (_c, p) => deps.checkPassphrase(String(p.passphrase ?? '')));
  // Deleting the identity: everything the app keeps goes, for good. Only for someone who has the passphrase.
  bon('identity.delete', (_c, p) => alone(async () => {
    deps.checkPassphrase(String(p.passphrase ?? ''));
    await deps.stack.close();
    await deps.closeStores();
    for (const f of readdirSync(deps.home)) rmSync(join(deps.home, f), { recursive: true, force: true });
  }));

  const ready = async () => { await recover(); await swap; };
  return { ready };
}
