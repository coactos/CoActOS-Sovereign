// SPDX-License-Identifier: GPL-3.0-only OR LicenseRef-TrustStackers-Commercial
// Copyright (C) 2026 Trust Stackers
//
// Copied from TrustStackers/agent-app-mobile (patches/argon2-shim/index.js)
// for the CoActOS device shell (S3). Licence-compatible with CoActOS (AGPL-3.0).

/**
 * Pure-JS `@node-rs/argon2` shim.
 *
 * The core uses `@node-rs/argon2` to derive the AES key that encrypts a VTA's
 * private keys. That package is a native N-API addon, and native addons do not
 * load inside the Capacitor embedded Node runtime on Android (the plugin loads
 * Node with `System.loadLibrary("node")`/RTLD_LOCAL, so the addon's `dlopen`
 * cannot resolve the host's `napi_*` symbols). The core calls exactly one
 * function with fixed, format-defined parameters, so a byte-compatible pure-JS
 * derivation is safe:
 *
 *   hashRaw(passphrase, { salt, outputLen: 32, algorithm: Argon2id,
 *                         memoryCost: 19456, timeCost: 2, parallelism: 1 })
 */
import { argon2idAsync } from '@noble/hashes/argon2.js';

/** Mirrors `@node-rs/argon2`'s `Algorithm` enum (numeric values matter). */
export const Algorithm = {
  Argon2d: 0,
  Argon2i: 1,
  Argon2id: 2,
};

export async function hashRaw(password, options = {}) {
  const {
    salt,
    outputLen = 32,
    algorithm = Algorithm.Argon2id,
    memoryCost = 19456,
    timeCost = 2,
    parallelism = 1,
  } = options;

  if (algorithm !== Algorithm.Argon2id) {
    throw new Error(`@node-rs/argon2 shim: only Argon2id is implemented (received algorithm=${algorithm}).`);
  }
  if (!(salt instanceof Uint8Array) || salt.length === 0) {
    throw new Error('@node-rs/argon2 shim: `salt` must be a non-empty Uint8Array.');
  }

  const params = {
    m: memoryCost, // both APIs express the memory cost in KiB
    t: timeCost,
    p: parallelism,
    dkLen: outputLen,
  };
  // CoActOS: on iOS the WebView is much faster at this (www/nodejs/passphrase-key.js).
  return (await globalThis.coactosDeriveKey?.(password, salt, params)) ?? argon2idAsync(password, salt, params);
}
