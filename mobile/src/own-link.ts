/** The person's own links (kept as `asset` in the phone's database). Free of React so it can be tested on its own. */

/** What can be opened in the browser. Anything else says where something is kept. */
export const webAddress = (where: string): string | null => {
  try {
    const u = new URL(where.trim());
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.href : null;
  } catch { return null; }
};

/** People leave `https://` out. Only what looks like a website gets it, so that a file path stays as it was typed. */
export const typedAddress = (typed: string): string => {
  const s = typed.trim();
  return /^(?![a-z]+:\/\/)[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}(:\d+)?\/\S*$/i.test(s) || /^www\.\S+\.[a-z]{2,}$/i.test(s) ? `https://${s}` : s;
};

/** For one line in a list: the site, or the place as it was typed. */
export const shortAddress = (where: string): string => {
  const web = webAddress(where);
  return web ? new URL(web).host.replace(/^www\./, '') : where;
};
