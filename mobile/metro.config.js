// Metro config for the CoActOS mobile app.
//
// Expo auto-configures the npm-workspace monorepo (watchFolders etc.). Two
// additions let the P2P Trust Stack (`@p2p-trust-stack/core`) bundle for the device:
//   1. `node:crypto` → vta-core's device shim (only createHash/randomBytes are used).
//   2. TypeScript-style `./foo.js` imports resolve to `./foo.ts` when no .js exists
//      (the trust stack uses nodenext import specifiers).
const path = require('path');
const { getDefaultConfig } = require('expo/metro-config');

const config = getDefaultConfig(__dirname);

const ALIASES = {
  'node:crypto': path.resolve(__dirname, '../vta-core/src/shims/node-crypto.ts'),
};

config.resolver.resolveRequest = (context, moduleName, platform) => {
  if (ALIASES[moduleName]) {
    return { type: 'sourceFile', filePath: ALIASES[moduleName] };
  }
  try {
    return context.resolveRequest(context, moduleName, platform);
  } catch (err) {
    if (moduleName.startsWith('.') && moduleName.endsWith('.js')) {
      return context.resolveRequest(context, moduleName.replace(/\.js$/, '.ts'), platform);
    }
    throw err;
  }
};

module.exports = config;
