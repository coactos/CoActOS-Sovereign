// Must be the first import in index.ts: installs Buffer, crypto.getRandomValues,
// crypto.randomUUID and a minimal crypto.subtle before any trust-stack module loads.
import * as ExpoCrypto from 'expo-crypto';
import { installDevicePolyfills } from '@coactos/vta-core/device-polyfills';

export const installedPolyfills = installDevicePolyfills({
  getRandomValues: ExpoCrypto.getRandomValues as never,
  randomUUID: ExpoCrypto.randomUUID,
});
