/** The terms of use, and whether they were accepted on this phone. A new date asks everyone again. */
export const TERMS_DATE = '2026-12-28';
/** Both app stores ask for a way to reach us. */
export const CONTACT = 'Marble Valley Collective, LLC, doing business as CoActOS: team@coactos.com';

export const PRIVACY_URL = 'https://sovereign.coactos.com/privacy';

const KEY = 'coactos.terms';
let accepted = (() => { try { return globalThis.localStorage?.getItem(KEY) ?? null; } catch { return null; } })();
const listeners = new Set<() => void>();

export const terms = {
  accepted: (): boolean => accepted === TERMS_DATE,
  accept(): void {
    accepted = TERMS_DATE;
    try { localStorage.setItem(KEY, TERMS_DATE); } catch { /* asked again at the next start */ }
    for (const tell of listeners) tell();
  },
  subscribe(tell: () => void): () => void { listeners.add(tell); return () => { listeners.delete(tell); }; },
};

export const TERMS: Array<[title: string, text: string]> = [
  ['What you agree to', 'CoActOS lets organizations work and decide together. By using it you agree to these terms, and to the rules of each organization you join. You have to be at least 16.'],
  ['How we treat each other', 'There is no tolerance for objectionable content or abusive people. Do not post or send anything that harasses, threatens or demeans someone, incites hatred or violence, sexualizes anyone or exploits children, spreads private details about others, is meant to defraud, or is against the law.'],
  ['Reporting and blocking', 'You can report a message, a document or a person. The report goes to the admins of the organization, who are expected to look at it within 24 hours, remove what breaks these terms and, where needed, remove the person. You can also block someone, and you will not get messages from them.'],
  ['Who is responsible', 'What you write is yours, and you are responsible for it. Each organization is responsible for what happens in it. If an organization we host does not act against serious abuse, we can close it.'],
  ['Your identity', 'Your identity and its keys are on your phone. If you lose your phone and your 24 words, nobody can bring them back. You can delete your identity at any time, under Profile.'],
  ['No guarantee', 'We do our best to keep CoActOS working and safe, but we cannot promise that it always is. Keep a backup of what matters to you.'],
];
