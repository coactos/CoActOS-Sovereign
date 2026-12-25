/**
 * Documents — rich, co-editable markdown text (ported from the SaaS, D-34, re-keyed
 * to Sovereign). A document is a Space/group document (scoped to a circle and shared
 * with its members) or a personal one (private to its creator, written by an earlier app; new personal documents stay on the phone). Every change is
 * recorded in the document's activity log for verifiability.
 */

export const DOCUMENT_TYPES = [
  'note', 'meeting_notes', 'specification', 'report', 'guideline', 'reference', 'plan', 'other',
] as const;
export type DocumentType = (typeof DOCUMENT_TYPES)[number];

export const DOCUMENT_TYPE_LABELS: Record<DocumentType, string> = {
  note: 'Note',
  meeting_notes: 'Meeting notes',
  specification: 'Specification',
  report: 'Report',
  guideline: 'Guideline',
  reference: 'Reference',
  plan: 'Plan',
  other: 'Other',
};

/** A document as it appears in a list (content is omitted). */
export interface DocumentSummary {
  id: string;
  circleId: string | null;
  title: string;
  description: string;
  docType: DocumentType;
  tags: string[];
  version: number;
  createdBy: string;
  /** The name of the AI agent that drafted it, if one did. */
  draftedBy?: string;
  updatedBy: string | null;
  createdAt: string;
  updatedAt: string;
}

/** A document with its full markdown content. */
export interface DocumentDetail extends DocumentSummary {
  content: string;
}

/** One entry in a document's activity log. */
export interface DocumentEvent {
  id: number;
  documentId: string;
  actorDisplayName: string | null;
  kind: 'created' | 'updated';
  at: string;
  note: string;
}