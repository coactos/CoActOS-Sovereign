/** One step in keeping a shared copy right: what to ask the organization for, and what its answer means. */
import type { InstanceClient } from '@coactos/client-core';
import type { ItemShare, ShareContent } from './personal-space';

export type ShareApi = Pick<InstanceClient,
  'spaceAssets' | 'createSpaceAsset' | 'updateSpaceAsset' | 'removeSpaceAsset' | 'documents' | 'createDocument' | 'updateDocument' | 'deleteDocument'>;
type Outcome = { remoteId: string; mark: string } | { error: string } | 'removed' | 'gone';

const statusOf = (e: unknown) => (e as { status?: number }).status;
/** The organization answered and will not do it, as against not being reachable. */
export const refused = (e: unknown): boolean => { const s = statusOf(e); return s !== undefined && s >= 400 && s < 500 && s !== 401 && s !== 408 && s !== 429; };
const isGone = (e: unknown) => statusOf(e) === 404 || statusOf(e) === 410;

/** What needs doing without being asked. A document's copy is only brought up to date when the person says so. */
export const isDue = (s: ItemShare): boolean => s.status === 'waiting' || s.status === 'removing' || (s.status === 'changed' && s.kind === 'link');

/** Send, update or take back one copy. Throws when the organization could not be reached. */
export async function settleShare(s: ItemShare, api: ShareApi, token: string, content: () => Promise<ShareContent>): Promise<Outcome | null> {
  try {
    if (s.status === 'removing') {
      const remoteId = s.remoteId ?? await arrived(s, api, token);
      if (remoteId) await (s.kind === 'link' ? api.removeSpaceAsset(token, s.groupId, remoteId) : api.deleteDocument(token, remoteId, s.groupId));
      return 'gone';
    }
    if (s.status !== 'waiting' && s.status !== 'changed') return null;
    const c = await content();
    if (c.kind === 'link') {
      const body = { ...c.link, shareId: s.id };
      if (s.remoteId) {
        await api.updateSpaceAsset(token, s.groupId, s.remoteId, { name: body.name, contentRef: body.contentRef, contentDigest: body.contentDigest, shareId: s.id });
        return { remoteId: s.remoteId, mark: c.mark };
      }
      const { id } = await api.createSpaceAsset(token, s.groupId, body);
      if (!id) return { error: 'The organization’s server needs to be updated first.' };
      return { remoteId: id, mark: c.mark };
    }
    const body = { ...c.document, shareId: s.id };
    const { document } = s.remoteId ? await api.updateDocument(token, s.remoteId, body, s.groupId) : await api.createDocument(token, s.groupId, body);
    return { remoteId: document.id, mark: c.mark };
  } catch (e) {
    if (isGone(e)) return s.status === 'removing' ? 'gone' : 'removed';
    if (refused(e)) return { error: (e as Error).message };
    throw e;
  }
}

/** The answer to sending it may have been lost, so look whether it got there. */
async function arrived(s: ItemShare, api: ShareApi, token: string): Promise<string | null> {
  try {
    const there: Array<{ id: string; shareId?: string }> = s.kind === 'link'
      ? (await api.spaceAssets(token, s.groupId)).assets : (await api.documents(token, s.groupId)).documents;
    return there.find((x) => x.shareId === s.id)?.id ?? null;
  } catch (e) {
    if (statusOf(e) === 403) return null; // never in it, or not any more
    throw e;
  }
}
