/** Decision helpers for screens: shared definitions plus a short fingerprint of a signed artifact. */
import { artifactDigest } from '@coactos/vta-core';

export { POSITIONS, POSITION_WORDS, TEMPLATE_BY_TYPE, DECISION_TEMPLATES } from '@coactos/client-core';
export type { DecisionDetail, Position } from '@coactos/client-core';

/** First 16 hex digits of an artifact's digest, grouped: enough to compare by eye. */
export function artifactDigestHint(artifact: unknown): string {
  return artifactDigest(artifact).slice(7, 23).replace(/(.{4})/g, '$1 ').trim();
}
