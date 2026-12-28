/** Reporting and blocking, and the check for words that are only there to hurt. Shared by apps and servers. */
export const REPORT_REASONS = {
  harassment: 'Harassment or bullying',
  hate: 'Hate against a group of people',
  threat: 'Threats or violence',
  sexual: 'Sexual content',
  fraud: 'Spam or fraud',
  illegal: 'Something illegal',
  other: 'Something else',
} as const;
export type ReportReason = keyof typeof REPORT_REASONS;
export type ReportSubject = 'message' | 'document' | 'person';
export type ReportOutcome = 'removed' | 'handled' | 'nothing';

export interface NewReport {
  subject: ReportSubject;
  reason: ReportReason;
  note?: string;
  /** For a person. */
  did?: string;
  /** For a message: which one, and its text as this phone shows it, because the server can't read it. */
  conversationId?: string;
  seq?: number;
  quote?: string;
  /** For a document. */
  documentId?: string;
}

export interface Report {
  id: string;
  subject: ReportSubject;
  reason: ReportReason;
  note: string;
  quote: string;
  createdAt: string;
  reporter: { did: string; displayName: string };
  about: { did: string; displayName: string; /** Still a member. */ here: boolean };
  document: { id: string; title: string; circleId: string | null } | null;
  /** Null while nobody has dealt with it. */
  closed: { at: string; by: string; outcome: ReportOutcome; answer: string } | null;
}

export interface Safety {
  /** The people you blocked. */
  blocked: Array<{ did: string; displayName: string }>;
  /** For admins: open ones first. Reports about yourself are left out. Null for everyone else. */
  reports: Report[] | null;
}

/**
 * Slurs and calls to suicide, in English. Encoded so that nobody comes across them by reading or searching this code.
 * Kept short on purpose: words with an everyday meaning, or that people use for themselves, are left to reports.
 */
const WORDS = new Set(decode('bmlnZ2VyIG5pZ2dlcnMgZmFnZ290IGZhZ2dvdHMga2lrZSBraWtlcyBzcGljIHNwaWNzIHdldGJhY2sgd2V0YmFja3MgcmFnaGVhZCByYWdoZWFkcyB0b3dlbGhlYWQgdG93ZWxoZWFkcyBnb29rIGdvb2tzIGt5cw==').split(' '));
const PHRASES = decode('a2lsbCB5b3Vyc2VsZnxnbyBoYW5nIHlvdXJzZWxmfGdvIGRpZSBpbiBhIGZpcmU=').split('|');

function decode(b: string): string { return atob(b); }

const LOOKS_LIKE: Record<string, string> = { 0: 'o', 1: 'i', 3: 'e', 4: 'a', 5: 's', 7: 't', '@': 'a', $: 's', '!': 'i' };

/** Does this text hold a word or phrase that is only there to hurt? */
export function isHateful(text: string): boolean {
  const plain = text.normalize('NFKD').replace(/[\u0300-\u036f\u200b-\u200d\ufeff]/g, '').toLowerCase();
  // As written, and with the figures and signs people put in the place of letters. A closing "!" is just that.
  return [plain, plain.replace(/[!$@]+(?=\s|$)/g, ' ').replace(/[013457@$!]/g, (c) => LOOKS_LIKE[c])].some((v) => {
    const words = v.replace(/(\p{L})\1{2,}/gu, '$1$1').split(/[^\p{L}]+/u).filter(Boolean);
    const line = ` ${words.join(' ')} `;
    return words.some((w) => WORDS.has(w)) || PHRASES.some((p) => line.includes(` ${p} `));
  });
}

export const HATEFUL = 'This holds words that are only there to hurt people. Please write it another way.';
