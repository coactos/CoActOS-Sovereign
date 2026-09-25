/**
 * The web app does not hold a VTA: identity lives in the laptop's agent-app or
 * on the person's phone (see docs/coactos-sovereign-plan.md §4.0). Screens that
 * need the on-device VTA are phone-only and redirect away on the web; this stub
 * keeps them from pulling expo-sqlite / SecureStore into the web bundle.
 */
export interface SavedInstance {
  url: string;
  orgName: string;
  role: 'founding_admin' | 'member';
  addedAt: number;
}

export function getDevice(): never {
  throw new Error('Your identity is not stored in the browser. Use the CoActOS app on your phone.');
}

export function secureStore(): never {
  throw new Error('Secure storage is not available in the browser.');
}
