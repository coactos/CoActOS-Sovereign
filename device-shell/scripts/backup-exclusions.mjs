/**
 * What a phone's own automatic backup (Google, iCloud) must never contain: this identity's
 * key, from which the 24 words follow, and every other key or passphrase. Everything else
 * is backed up. A file that mixes keys with ordinary data is left out as a whole; what
 * that costs is said beside it.
 *
 * One list for both platforms: patch-android-backup.mjs and patch-ios-scanner.mjs use it.
 * Something new that holds a secret has to be added here.
 */
/** In the agent's data folder, `p2pts`. A name ending in `/` is a whole folder. */
export const AGENT_DATA = [
  'coactos-secrets.json', // the key itself, locked with the passphrase
  'coactos-secrets.json.new', // the same, while it is being saved
  'vta/', // the trust stack's agent: its encrypted keys, and with them the profiles
  'contexts/', // keys the trust stack makes for other apps; empty so far
  'coactos-restore/', // a restore being put together
  'coactos-before-restore/', // what a restore moved out of the way
  'coactos-backup.tmp', // a backup being made
];

/** Android: the web view's storage holds chat keys, and with them the list of organizations. */
export const ANDROID = [
  ...AGENT_DATA.map((p) => ['file', `p2pts/${p}`]),
  ['root', 'app_webview/'],
  ['sharedpref', 'WSSecureStorageSharedPreferences.xml'], // the passphrase kept for one-touch unlock
];

/** iOS, in Library: the same web storage, and the pictures iOS takes of the screen when the app is left. */
export const IOS_LIBRARY = ['WebKit/', 'SplashBoard/'];
