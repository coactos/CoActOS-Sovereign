/** Deleting the identity: first out of every organization, then everything on this phone. */
import { request } from './agent';
import { forgetBiometric } from './biometric';
import { forgetPush } from './org-push';
import { knownOrgs, openOrg } from './session';
import { forgetOrg } from './leaving';
import { isFormer } from './leaving-words';

export interface Stuck { url: string; orgName: string; why: string }

const within = <T,>(ms: number, p: Promise<T>): Promise<T> => Promise.race([p, new Promise<T>((_, no) => setTimeout(() => no(new Error('Its server does not answer.')), ms))]);

async function leave(url: string): Promise<void> {
  const s = await openOrg(url);
  const token = await s.token();
  // An older server would let them go but keep their name and messages.
  if (!(await s.api.me(token)).safety) throw new Error('Its server is too old to remove your name and messages. Ask an admin there to update it.');
  await s.api.leaveOrganization(token, true);
}

/** Leave them all, and have what was written there removed. Returns those where that did not work. */
export async function leaveEverywhere(): Promise<Stuck[]> {
  const stuck: Stuck[] = [];
  for (const o of await knownOrgs()) {
    try {
      await within(30_000, leave(o.url));
      await forgetOrg(o.url);
    } catch (e) {
      if (isFormer((e as Error).message)) await forgetOrg(o.url);
      else stuck.push({ url: o.url, orgName: o.orgName, why: (e as Error).message });
    }
  }
  return stuck;
}

/** Fails, with nothing deleted, when the passphrase is not right. Afterwards the app starts as if it were new. */
export async function deleteFromPhone(passphrase: string): Promise<void> {
  await checkPassphrase(passphrase);
  await Promise.allSettled((await knownOrgs()).map((o) => within(5_000, forgetPush(o.url))));
  await request<void>('identity.delete', { passphrase });
  await forgetBiometric();
  const { Directory, Filesystem } = await import('@capacitor/filesystem');
  await Filesystem.rmdir({ path: 'backup', directory: Directory.Cache, recursive: true }).catch(() => { /* none */ });
  localStorage.clear();
  location.replace('/');
}

export const checkPassphrase = (passphrase: string) => request<void>('identity.check', { passphrase });
