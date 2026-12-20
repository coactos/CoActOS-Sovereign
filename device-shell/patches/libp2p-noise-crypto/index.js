/**
 * Pure-JS noise crypto for the embedded agent.
 *
 * The stock `@chainsafe/libp2p-noise` Node entry imports the WASM
 * `@chainsafe/as-sha256` + `@chainsafe/as-chacha20poly1305` and instantiates
 * them at module load. The nodejs-mobile iOS runtime has no `WebAssembly`, so
 * opening the trust stack fails with "WebAssembly is not defined". This is the
 * package's own browser entry (`index.browser.js`): `defaultCrypto = pureJsCrypto`
 * over `@noble/*` — identical results, no WASM, no native module.
 */
import { pureJsCrypto } from './js.js';
export { pureJsCrypto };
export const defaultCrypto = pureJsCrypto;
