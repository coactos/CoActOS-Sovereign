// Crypto primitives
export type { Ed25519KeyPair, X25519KeyPair, HpkeKeyPair } from './primitives.js';
export {
  generateEd25519KeyPair,
  signEd25519,
  verifyEd25519,
  generateX25519KeyPair,
  ed25519ToX25519,
  sha256,
  blake2b256,
  hkdf,
  generateHpkeKeyPair,
  importHpkePublicKey,
  importHpkeKeyPair,
  hpkeAuthSeal,
  hpkeAuthOpen,
} from './primitives.js';

// CESR codec
export { cesrEncode, cesrDecode, cesrEncodeGroup, cesrDecodeGroup, CESR_CODES } from './cesr.js';
export type { CesrCode } from './cesr.js';

// Code table (for consumers that need the raw constants)
export { CESR_BYTE_LENGTHS } from './codes.js';

// BIP-39 seed phrase (cross-device VTA key transfer)
export {
  BIP39_ENGLISH_WORDLIST,
  exportSeedPhrase,
  importSeedPhrase,
  validateMnemonic,
} from './seed-phrase.js';
export type { SeedPhraseResult } from './seed-phrase.js';
