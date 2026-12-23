/** Copying the personal documents an earlier app kept on an organization's server to this phone. Nothing on the server is changed. */
import type { DocumentDetail, DocumentEvent, DocumentSummary, DocumentType } from '@coactos/client-core';

/** A document as the server has it, with its whole history, oldest first. Times are in milliseconds. */
export interface DocumentToImport {
  id: string; title: string; description: string; content: string; docType: DocumentType; tags: string[];
  version: number; createdAt: number; updatedAt: number;
  events: Array<{ kind: 'created' | 'updated'; at: number; note: string }>;
}

const time = (iso: string): number => {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) throw new Error('It has a date that could not be read.');
  return t;
};

/** Refuses anything that is not all there: a different document or version, or no history. (A history may be shorter than the version: an old server could miss an entry.) */
export function toImport(listed: DocumentSummary, d: DocumentDetail, history: readonly DocumentEvent[]): DocumentToImport {
  if (d.id !== listed.id || d.version !== listed.version || typeof d.content !== 'string') throw new Error('It changed or arrived incomplete. Try again.');
  if (!history.length || history.some((e) => e.documentId !== d.id)) throw new Error('Its history arrived incomplete. Try again.');
  return {
    id: d.id, title: d.title, description: d.description, content: d.content, docType: d.docType, tags: d.tags,
    version: d.version, createdAt: time(d.createdAt), updatedAt: time(d.updatedAt),
    // The server lists the newest first.
    events: [...history].reverse().map((e) => ({ kind: e.kind, at: time(e.at), note: e.note })),
  };
}

export interface ImportPorts {
  list(): Promise<DocumentSummary[]>;
  read(id: string): Promise<{ document: DocumentDetail; events: DocumentEvent[] }>;
  imported(): Promise<string[]>;
  store(d: DocumentToImport): Promise<unknown>;
}
export interface ImportResult { onServer: number; copied: number; alreadyHere: number; failed: Array<{ title: string; error: string }>; /** Every document the server has is on this phone. */ complete: boolean }

/** One that fails is reported and holds up no other. Whether all are here is checked afterwards against the server's list, not assumed. */
export async function importDocuments(p: ImportPorts): Promise<ImportResult> {
  const before = new Set(await p.imported());
  const listed = await p.list();
  const failed: ImportResult['failed'] = [];
  for (const d of listed.filter((x) => !before.has(x.id))) {
    try {
      const { document, events } = await p.read(d.id);
      await p.store(toImport(d, document, events));
    } catch (e) { failed.push({ title: d.title, error: (e as Error).message }); }
  }
  const after = new Set(await p.imported());
  const now = await p.list();
  return {
    onServer: now.length, alreadyHere: now.filter((d) => before.has(d.id)).length,
    copied: now.filter((d) => after.has(d.id) && !before.has(d.id)).length, failed, complete: now.every((d) => after.has(d.id)),
  };
}
