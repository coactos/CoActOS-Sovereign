/**
 * Bundle entry for the embedded agent (S3, Path A).
 *
 * The agent runs the *same* CoActOS trust layer the phone app runs — `vta-core`'s
 * `EmbeddedVtaLayer` — so the iPad behaves identically to an Android device: the
 * VTA keys and every trust operation (contexts, signature credentials, peer VRCs)
 * live in the agent, and the WebView talks to it over the bridge.
 *
 * `vta-core` is TypeScript; the agent (nodejs-mobile) runs plain JS, so esbuild
 * bundles this entry to `www/nodejs/vta.bundle.mjs`. Everything cross-platform is
 * re-exported as-is; the only Node-specific piece is the SQLite `DataSource`
 * (`node:sqlite`) from the published stack.
 */
export * from '@coactos/vta-core';
export * from '@coactos/app-core';
export { SqliteDataSource } from '@p2p-trust-stack/core/db/sqlite-data-source.js';
