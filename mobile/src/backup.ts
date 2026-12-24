/**
 * Backups and restoring, from the screens' side (device only). The agent makes, opens and
 * checks the file; this hands it to the phone's own share sheet and reads one the person
 * picks. No organization's server is involved in either.
 */
import { Directory, Filesystem } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';
import { VERSION, type RestoreProof } from '@coactos/client-core';
import { request } from './agent';
import { backupFileName, destinationOf, type BackupStatus, type Destination } from './backup-reminder';
import { instances, type SavedInstance } from './shell-client';

const FOLDER = 'backup';

export const backupStatus = () => request<BackupStatus & { restoredAt: number | null }>('backup.status', { orgs: instances.list() });

export interface MadeBackup { name: string; madeAt: number; mark: string; went: Destination }

/**
 * Make a backup and let the person choose where it goes. Null when they closed the share
 * sheet. It counts as their backup only once they say it is safe (`confirmBackup`): the
 * phone does not tell an app where a file ended up. The encrypted copy handed to the share
 * sheet sits in the app's cache until the next one, as another app may still be reading it.
 */
export async function makeBackup(): Promise<MadeBackup | null> {
  const made = await request<{ file: string; madeAt: number; mark: string }>('backup.create', { orgs: instances.list(), app: VERSION });
  const name = backupFileName(made.madeAt);
  await Filesystem.rmdir({ path: FOLDER, directory: Directory.Cache, recursive: true }).catch(() => { /* none yet */ });
  const { uri } = await Filesystem.writeFile({ path: `${FOLDER}/${name}`, data: made.file, directory: Directory.Cache, recursive: true });
  try {
    const { activityType } = await Share.share({ files: [uri], dialogTitle: 'Save your backup' });
    return { name, madeAt: made.madeAt, mark: made.mark, went: destinationOf(activityType) };
  } catch (e) {
    if (/cancel/i.test(String((e as Error)?.message))) return null;
    throw e;
  }
}

export const confirmBackup = (b: MadeBackup) => request<void>('backup.saved', { madeAt: b.madeAt, mark: b.mark });

export interface PickedFile { name: string; data: string }

/** Let the person pick a file with the phone's own file browser. Null when they close it. */
export function pickBackupFile(): Promise<PickedFile | null> {
  return new Promise((resolve, reject) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.style.display = 'none';
    const done = (fn: () => void) => { input.remove(); fn(); };
    input.oncancel = () => done(() => resolve(null));
    input.onchange = () => {
      const file = input.files?.[0];
      if (!file) return done(() => resolve(null));
      const reader = new FileReader();
      reader.onerror = () => done(() => reject(new Error('This file could not be read. Choose it again.')));
      reader.onload = () => done(() => resolve({ name: file.name, data: String(reader.result).replace(/^[^,]*,/, '') }));
      reader.readAsDataURL(file);
    };
    document.body.appendChild(input);
    input.click();
  });
}

export interface Restored { did: string; name: string; madeAt: number | null; orgs: SavedInstance[] }

/** The words go to the agent on this phone and nowhere else. */
export const restore = {
  /** Fails when the words are not a valid phrase. */
  checkWords: (mnemonic: string) => request<void>('restore.checkWords', { mnemonic }),
  /** Signed on this phone, for one organization and one try. What comes back holds public keys and signatures only. */
  prove: (p: { mnemonic: string; domain: string; nonce: string }) => request<{ proofs: RestoreProof[] }>('restore.prove', p),
  fromBackup: (p: { file: string; mnemonic: string; passphrase: string }) => request<Restored>('restore.fromBackup', p),
  /** The phone's own backup brought everything back but the key. */
  needsWords: () => request<boolean>('restore.needsWords'),
  unlock: (p: { mnemonic: string; passphrase: string }) => request<Restored>('restore.unlock', p),
  /** For someone without the words. Nothing is deleted. */
  setAside: () => request<void>('restore.setAside'),
  fromWords: (p: { mnemonic: string; did: string; log: string[]; name: string; passphrase: string }) => request<Restored>('restore.fromWords', p),
};
