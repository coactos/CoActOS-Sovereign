/**
 * DTG Credential Adapters — barrel export.
 */
export { toDtgVmc, serializeVmc } from './dtg-vmc.js';
export type { VmcAdapterParams } from './dtg-vmc.js';

export { toDtgVwc, serializeVwc } from './dtg-vwc.js';
export type { VwcAdapterParams } from './dtg-vwc.js';

export { toDtgVic, serializeVic } from './dtg-vic.js';
export type { VicAdapterParams } from './dtg-vic.js';

export { toDtgVpc, serializeVpc } from './dtg-vpc.js';
export type { VpcAdapterParams } from './dtg-vpc.js';

export { toDtgVec, serializeVec } from './dtg-vec.js';
export type { VecAdapterParams } from './dtg-vec.js';

export { profileToJCard, buildRCard } from './rcard.js';
